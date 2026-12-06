import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CaptureOrchestrator } from '../src/capture/orchestrator.js';
import {
  evaluateContentSignals,
  isAiAndReconstructionAllowedBySignals,
  parseRobotsTxt
} from '../src/capture/robots.js';
import { startOfflineReplayServer } from '../src/quality/replay-and-fidelity.js';
import { neutralizeSensitiveForms } from '../src/security/ownership.js';
import { FIXED_CRAWLER_USER_AGENT, SecurityError } from '../src/security/ssrf.js';
import { createApp } from '../src/server/app.js';

describe('Abuse Resistance, Content-Signal, Modes & Cost Model', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-abuse-'));
    server = http.createServer((req, res) => {
      if (req.url === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('User-agent: *\nAllow: /\nContent-Signal: ai-train=no, ai-input=no\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html lang="en"><body><h1>Portal</h1><form action="/auth" method="POST"><input type="password" name="pw"><button type="submit">Sign in</button></form></body></html>'
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('uses a fixed non-configurable User-Agent pointing to /crawler/', () => {
    expect(FIXED_CRAWLER_USER_AGENT).toBe('WebRebuilderBot/0.1 (+https://rebuildweb.github.io/crawler/)');
  });

  it('neutralizes credential and payment forms by default', () => {
    const res = neutralizeSensitiveForms(
      '<html><body><form action="/pay"><input type="password" name="pass"><button type="submit">Go</button></form></body></html>'
    );
    expect(res.neutralizedCount).toBe(1);
    expect(res.html).toContain('action="#neutralized"');
    expect(res.html).toContain('data-disabled-action="/pay"');
    expect(res.html).toContain('disabled="disabled"');
    expect(res.html).toContain('WebRebuilder Notice:');
  });

  it('parses Content-Signal directives and blocks reconstruction when ai-train=no / ai-input=no', async () => {
    const rules = parseRobotsTxt('User-agent: *\nContent-Signal: ai-train=no, ai-input=no\n');
    expect(rules.contentSignals.aiTrain).toBe(false);
    expect(rules.contentSignals.aiInput).toBe(false);
    expect(isAiAndReconstructionAllowedBySignals(rules).allowed).toBe(false);

    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const job = await orchestrator.createAndRunCapture({
      url: baseUrl,
      mode: 'editable-reconstruction',
      maxPages: 1
    });
    expect(job.reconstruction).toBeUndefined();
    const report = JSON.parse(
      fs.readFileSync(path.join(job.workspaceDir, 'reports/capture-report.json'), 'utf8')
    ) as { contentSignalDecision: { aiInputAndReconstructionAllowed: boolean; aiTrainingAllowed: boolean; archivingAllowed: boolean } };
    expect(report.contentSignalDecision.aiInputAndReconstructionAllowed).toBe(false);
    expect(report.contentSignalDecision.aiTrainingAllowed).toBe(false);
    expect(report.contentSignalDecision.archivingAllowed).toBe(true);
  });

  it('distinguishes ai-train=no, search=no, IETF Content-Usage, and reports unrecognized directives', () => {
    const rules = parseRobotsTxt(
      'User-agent: *\nContent-Signal: ai-train=no, search=no, unknown-flag=maybe\nContent-Usage: train-ai=n, ai-use=y\n'
    );
    const decision = evaluateContentSignals(rules);
    expect(decision.archivingAllowed).toBe(true);
    expect(decision.aiTrainingAllowed).toBe(false);
    expect(decision.searchIndexingAllowed).toBe(false);
    expect(decision.aiInputAndReconstructionAllowed).toBe(true);
    expect(decision.unrecognizedDirectives).toContain('unknown-flag=maybe');
  });

  it('serves offline replay with strict CSP sandbox headers and supports archive search & tags', async () => {
    const offlineDir = path.join(tempRoot, 'csp-offline');
    fs.mkdirSync(path.join(offlineDir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(offlineDir, 'pages', 'index.html'), '<html><body>Safe Replay</body></html>');

    const replay = await startOfflineReplayServer(offlineDir);
    try {
      const res = await fetch(replay.url);
      // Default CSP must disable JS (script-src 'none')
      expect(res.headers.get('content-security-policy')).toContain("script-src 'none'");
      expect(res.headers.get('content-security-policy')).toContain("connect-src 'none'");

      // Symlink escape check
      const outsideFile = path.join(tempRoot, 'secret-outside.txt');
      fs.writeFileSync(outsideFile, 'SECRET');
      const symlinkPath = path.join(offlineDir, 'leak.txt');
      fs.symlinkSync(outsideFile, symlinkPath);
      const leakRes = await fetch(`${replay.url}/leak.txt`);
      expect(leakRes.status).toBe(403);
    } finally {
      await replay.close();
    }

    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const app = createApp({ orchestrator });
    const createRes = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: baseUrl, maxPages: 1 })
    });
    const created = (await createRes.json()) as { id: string };

    const tagRes = await app.request(`/v1/captures/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['portal', 'demo'] })
    });
    expect(tagRes.status).toBe(200);

    const searchRes = await app.request('/v1/captures?tag=portal');
    const searchData = (await searchRes.json()) as { captures: Array<{ id: string }> };
    expect(searchData.captures.some((c) => c.id === created.id)).toBe(true);
  });

  it('allows reconstruction when only ai-train=no is set (without ai-input=no) and caps quality score', async () => {
    const trainOnlyServer = http.createServer((req, res) => {
      if (req.url === '/robots.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('User-agent: *\nAllow: /\nContent-Signal: ai-train=no\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><body><h1>Train Opt-Out Only</h1></body></html>');
    });
    await new Promise<void>((resolve) => trainOnlyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = trainOnlyServer.address();
    const url = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';

    try {
      const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
      const job = await orchestrator.createAndRunCapture({
        url,
        mode: 'editable-reconstruction',
        maxPages: 1
      });
      expect(job.reconstruction).toBeDefined();
      const reconCategory = job.qualityReport?.categories.find((c) => c.category === 'Reconstruction scaffold');
      expect(reconCategory?.score).toBeLessThanOrEqual(75);
    } finally {
      await new Promise<void>((resolve) => trainOnlyServer.close(() => resolve()));
    }
  });

  it('defaults unverified domains to analyze-only (no offline/reconstructed copy) and enforces daily quota', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, { allowPrivateNetworkForTest: true }, 1);
    const job = await orchestrator.createAndRunCapture({ url: baseUrl, maxPages: 1 }, 'user_quota');
    expect(job.options.mode).toBe('analyze-only');
    expect(fs.existsSync(path.join(job.workspaceDir, 'offline'))).toBe(false);
    expect(fs.existsSync(path.join(job.workspaceDir, 'reconstructed'))).toBe(false);

    await expect(
      orchestrator.createAndRunCapture({ url: baseUrl, maxPages: 1 }, 'user_quota')
    ).rejects.toThrow(SecurityError);
  });

  it('blocks originUrl domain mismatch, enforces tenant isolation, and rejects unverified reconstruction', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, { allowPrivateNetworkForTest: true });
    const app = createApp({ orchestrator });

    // 1. originUrl mismatch bypass attempt must fail
    orchestrator.ownershipGuard.issueToken('victim.example', 'ip_1.1.1.1');
    await expect(
      orchestrator.ownershipGuard.verifyDomainOwnership({
        domain: 'victim.example',
        requesterId: 'ip_1.1.1.1',
        originUrl: baseUrl,
        ssrfOptions: { allowPrivateNetworkForTest: true }
      })
    ).rejects.toThrow(SecurityError);

    // 2. Unverified domain cannot run editable-reconstruction via API
    const blockedRecon = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '1.1.1.1' },
      body: JSON.stringify({ url: baseUrl, mode: 'editable-reconstruction', maxPages: 1 })
    });
    expect(blockedRecon.status).toBe(400);

    // 3. Tenant isolation: job created by 1.1.1.1 cannot be read by 2.2.2.2
    const okCreate = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '1.1.1.1' },
      body: JSON.stringify({ url: baseUrl, maxPages: 1 })
    });
    expect(okCreate.status).toBe(201);
    const created = (await okCreate.json()) as { id: string };

    const otherTenantRead = await app.request(`/v1/captures/${created.id}`, {
      headers: { 'x-forwarded-for': '2.2.2.2' }
    });
    expect(otherTenantRead.status).toBe(403);
  });
});
