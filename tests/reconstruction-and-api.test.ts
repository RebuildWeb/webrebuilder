import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CaptureOrchestrator } from '../src/capture/orchestrator.js';
import { ProjectBuilderRegistry } from '../src/reconstruction/project-builder.js';
import { createApp } from '../src/server/app.js';

describe('Same-Stack Reconstruction & End-to-End API', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-test-'));
    server = http.createServer((req, res) => {
      if (req.url === '/styles.css') {
        res.writeHead(200, { 'Content-Type': 'text/css' });
        res.end('body { color: #111827; font-family: Inter, sans-serif; }');
        return;
      }
      if (req.url === '/_next/static/app.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('console.log("next"); fetch("/api/products");');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Powered-By': 'Next.js' });
      res.end(`<!doctype html>
<html lang="en">
<head>
  <title>Demo Store</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <nav><a href="/tr">TR</a></nav>
  <main><h1>Welcome to Demo Store</h1><form action="/api/contact" method="POST"><input name="email"></form></main>
  <script id="__NEXT_DATA__" type="application/json">{}</script>
  <script src="/_next/static/app.js"></script>
</body>
</html>`);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (typeof addr === 'object' && addr) {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('captures, detects Next.js, generates OpenAPI + mock backend, reconstructs Next.js, and exports ZIP', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const app = createApp({ orchestrator, apiKey: 'test-key' });

    // Unauthorized check
    const unauth = await app.request('/v1/captures');
    expect(unauth.status).toBe(401);

    // Create capture
    const createRes = await app.request('/v1/captures', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': 'test-key' },
      body: JSON.stringify({ url: baseUrl, maxPages: 3, maxDepth: 1, reconstruct: true })
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; status: string; reconstruction: { adapterId: string } };
    expect(created.status).toBe('completed');
    expect(created.reconstruction.adapterId).toBe('nextjs');

    // Verify original, offline, reconstructed, api/openapi.yaml all exist separately
    const ws = path.join(tempRoot, created.id);
    expect(fs.existsSync(path.join(ws, 'original/pages/index.html'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'offline/pages/index.html'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'reconstructed/src/app/page.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'api/openapi.yaml'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'manifest.json'))).toBe(true);

    // Verify ZIP export
    const exportRes = await app.request(`/v1/captures/${created.id}/export`, {
      headers: { 'X-API-Key': 'test-key' }
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-type')).toBe('application/zip');
    const zipBytes = await exportRes.arrayBuffer();
    expect(zipBytes.byteLength).toBeGreaterThan(200);
  });

  it('selects strict stack adapter without switching frameworks', () => {
    const registry = new ProjectBuilderRegistry();
    const adapter = registry.selectAdapter({
      captureId: 'x',
      rootUrl: 'https://example.com',
      generatedAt: '',
      detections: [
        { name: 'WordPress', category: 'cms', confidence: 95, status: 'confirmed', evidence: [] }
      ],
      conflicts: [],
      primaryStack: {
        frontend: 'Vanilla HTML/CSS/JS',
        metaFramework: 'None',
        language: 'PHP',
        styling: 'Custom CSS',
        backend: 'PHP',
        database: 'UNKNOWN',
        buildTool: 'UNKNOWN',
        cms: 'WordPress'
      },
      notes: []
    });
    expect(adapter.id).toBe('wordpress');
  });
});
