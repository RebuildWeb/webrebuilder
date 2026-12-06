import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBrowserCapture } from '../src/capture/browser-engine.js';
import { FIXED_CRAWLER_USER_AGENT } from '../src/security/ssrf.js';

describe('Playwright Chromium Integration (User-Agent, route.fulfill, Screenshots)', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;
  const observedUserAgents: string[] = [];

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-chr-'));
    server = http.createServer((req, res) => {
      if (req.headers['user-agent']) {
        observedUserAgents.push(req.headers['user-agent']);
      }
      if (req.url === '/api/data') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, items: ['a', 'b'] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<!doctype html><html lang="en"><body><h1>Browser Test</h1><script>fetch("/api/data").then(r=>r.json());</script></body></html>'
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

  it('uses FIXED_CRAWLER_USER_AGENT, routes sub-requests via safeFetchWithSsrf, and captures screenshots when Chromium is installed', async () => {
    const res = await runBrowserCapture([baseUrl], tempRoot, { allowPrivateNetworkForTest: true });
    if (!res.available) {
      if (process.env.CI_WITH_CHROMIUM === 'true') {
        throw new Error(`Chromium must be available in CI_WITH_CHROMIUM mode: ${res.reason}`);
      }
      return;
    }

    expect(res.pagesVisited).toContain(baseUrl);
    expect(observedUserAgents.length).toBeGreaterThan(0);
    expect(observedUserAgents.every((ua) => ua === FIXED_CRAWLER_USER_AGENT)).toBe(true);
    expect(res.networkObservations.some((o) => o.url.endsWith('/api/data') && o.responseBodySha256)).toBe(true);
    expect(res.screenshots.length).toBeGreaterThanOrEqual(5);
    expect(fs.existsSync(path.join(tempRoot, res.screenshots[0]!.filePath))).toBe(true);
  });
});
