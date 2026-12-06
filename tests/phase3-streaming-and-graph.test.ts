import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CaptureOrchestrator } from '../src/capture/orchestrator.js';
import { isPathAllowedByRobots, parseRetryAfterMs, parseRobotsTxt } from '../src/capture/robots.js';
import { createApp } from '../src/server/app.js';

describe('Streaming ZIP, Async Jobs, Dependency Graph & Multi-Page Reconstruction', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-p3-'));
    server = http.createServer((req, res) => {
      if (req.url === '/styles/site.css') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end('@import "/styles/tokens.css"; body { background: url("/images/hero.png"); }');
        return;
      }
      if (req.url === '/styles/tokens.css') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end(':root { --bg: #050507; }');
        return;
      }
      if (req.url === '/images/hero.png' || req.url === '/images/hero-2x.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        return;
      }
      if (req.url === '/about') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><head><title>About</title></head><body><h1>About Page</h1><p>Second page content.</p></body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html lang="en"><head><title>Home</title><link rel="stylesheet" href="/styles/site.css"></head><body><h1>Home</h1><img src="/images/hero.png" srcset="/images/hero-2x.png 2x"><a href="/about">About</a></body></html>');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('captures srcset + CSS url()/@import into dependency-graph.json and reconstructs multiple pages', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const app = createApp({ orchestrator });

    const res = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: baseUrl, maxPages: 5, maxDepth: 1, reconstruct: true })
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string };

    const ws = path.join(tempRoot, created.id);
    const graph = JSON.parse(fs.readFileSync(path.join(ws, 'reports/dependency-graph.json'), 'utf8')) as {
      edges: Array<{ from: string; to: string; type: string }>;
    };
    expect(graph.edges.some((e) => e.to.endsWith('/images/hero-2x.png'))).toBe(true);
    expect(graph.edges.some((e) => e.to.endsWith('/styles/tokens.css') && e.type === 'css_dependency')).toBe(true);
    expect(fs.existsSync(path.join(ws, 'reconstructed/pages/about/index.html'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'reconstructed/RECONSTRUCTION_NOTICE.md'))).toBe(true);

    // Verify offline CSS url()/@import and internal <a href> link rewriting
    const offlineIndex = fs.readFileSync(path.join(ws, 'offline/pages/index.html'), 'utf8');
    expect(offlineIndex).toContain('href="about/index.html"');
    const offlineCssFiles = fs.readdirSync(path.join(ws, 'offline/css'));
    expect(offlineCssFiles.length).toBeGreaterThan(0);
    const offlineSiteCss = offlineCssFiles
      .map((f) => fs.readFileSync(path.join(ws, 'offline/css', f), 'utf8'))
      .join('\n');
    expect(offlineSiteCss).toContain('../images/');
    expect(offlineSiteCss).not.toContain('url("/images/hero.png")');

    // Streaming ZIP export
    const exportRes = await app.request(`/v1/captures/${created.id}/export`);
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toBe('application/zip');
    const zipBytes = await exportRes.arrayBuffer();
    expect(zipBytes.byteLength).toBeGreaterThan(300);
  });

  it('supports 202 Accepted async jobs, SSE events, and domain verification endpoints', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const app = createApp({ orchestrator });

    const verRes = await app.request('/v1/domains/verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: 'example.com', requesterId: 'dev_1' })
    });
    expect(verRes.status).toBe(201);
    const verData = (await verRes.json()) as { token: string };
    expect(verData.token).toContain('rw-verify-');

    const asyncRes = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: baseUrl, maxPages: 1, async: true })
    });
    expect(asyncRes.status).toBe(202);
    const asyncJob = (await asyncRes.json()) as { id: string; eventsUrl: string };

    const sseRes = await app.request(asyncJob.eventsUrl);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    // Wait for background async job to finish before afterAll cleans tempRoot
    for (let i = 0; i < 40; i++) {
      const st = orchestrator.getJob(asyncJob.id)?.status;
      if (st === 'completed' || st === 'failed' || st === 'cancelled') break;
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  it('enforces scope.excludePaths, exposes /dependencies, and persists capture jobs across restarts', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const app = createApp({ orchestrator });

    const res = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: baseUrl,
        maxPages: 5,
        maxDepth: 1,
        scope: { excludePaths: ['/about'] }
      })
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: string };

    const pagesRes = await app.request(`/v1/captures/${created.id}/pages`);
    const pagesData = (await pagesRes.json()) as { pages: Array<{ canonicalUrl: string }> };
    expect(pagesData.pages.some((p) => p.canonicalUrl.endsWith('/about'))).toBe(false);

    const depRes = await app.request(`/v1/captures/${created.id}/dependencies`);
    expect(depRes.status).toBe(200);
    const depData = (await depRes.json()) as { edges: unknown[] };
    expect(depData.edges.length).toBeGreaterThan(0);

    // Simulate process restart with a fresh CaptureOrchestrator pointing at same tempRoot
    const restarted = new CaptureOrchestrator(tempRoot, { allowPrivateNetworkForTest: true });
    const reloaded = restarted.getJob(created.id);
    expect(reloaded).toBeDefined();
    expect(reloaded?.status).toBe('completed');
    expect(reloaded?.manifest?.pages.length).toBeGreaterThan(0);
    expect(reloaded?.technologyReport?.primaryStack.frontend).toBe('Vanilla HTML/CSS/JS');
  });

  it('merges consecutive User-agent lines in robots.txt and parses HTTP-date Retry-After', () => {
    const rules = parseRobotsTxt(
      `User-agent: Googlebot\nUser-agent: WebRebuilderBot\nDisallow: /admin/\n`,
      'WebRebuilderBot'
    );
    expect(isPathAllowedByRobots('/admin/panel', rules)).toBe(false);
    expect(parseRetryAfterMs('3')).toBe(3000);
    const futureDate = new Date(Date.now() + 2000).toUTCString();
    expect(parseRetryAfterMs(futureDate)).toBeGreaterThanOrEqual(0);
  });
});
