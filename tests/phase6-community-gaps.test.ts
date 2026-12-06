import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isActionAllowedBySafetyDenylist } from '../src/capture/behaviors.js';
import { buildHar12 } from '../src/capture/har-exporter.js';
import { TechnologyDetectionEngine } from '../src/detection/technology-engine.js';
import { measureDomFidelity, startOfflineReplayServer } from '../src/quality/replay-and-fidelity.js';

describe('Phase 6: Safe Behaviors, HAR 1.2, Replay Server, Fidelity & Rule Schema', () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-p6-'));
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('blocks destructive actions via safety denylist while allowing safe UI interactions', () => {
    expect(isActionAllowedBySafetyDenylist('Buy Now')).toBe(false);
    expect(isActionAllowedBySafetyDenylist('Complete Checkout')).toBe(false);
    expect(isActionAllowedBySafetyDenylist('Delete Account')).toBe(false);
    expect(isActionAllowedBySafetyDenylist('Submit Order')).toBe(false);
    expect(isActionAllowedBySafetyDenylist('Open Navigation Menu')).toBe(true);
    expect(isActionAllowedBySafetyDenylist('Switch Tab')).toBe(true);
  });

  it('generates HAR 1.2 with redacted sensitive headers', () => {
    const har = buildHar12([
      {
        url: 'https://example.com/api/items?page=2',
        method: 'GET',
        statusCode: 200,
        mimeType: 'application/json',
        requestHeaders: { authorization: 'Bearer super-secret', accept: 'application/json' },
        responseHeaders: { 'set-cookie': 'sid=secret' },
        responseBodySample: '{"items":[]}',
        responseBodySizeBytes: 12,
        initiator: 'fetch',
        timestamp: '2026-12-06T00:00:00.000Z'
      }
    ]);
    expect(har.log.version).toBe('1.2');
    expect(har.log.entries[0]?.request.headers.find((h) => h.name === 'authorization')?.value).toBe('[REDACTED]');
    expect(har.log.entries[0]?.request.queryString).toEqual([{ name: 'page', value: '2' }]);
  });

  it('serves offline/ via local HTTP replay server and measures DOM fidelity with explicit notMeasured list', async () => {
    const offlineDir = path.join(tempDir, 'offline');
    fs.mkdirSync(path.join(offlineDir, 'pages'), { recursive: true });
    const html = '<html><body><h1>Hello World</h1><nav><a href="/a">A</a></nav><p>Sample offline replay page.</p></body></html>';
    fs.writeFileSync(path.join(offlineDir, 'pages', 'index.html'), html);

    const replay = await startOfflineReplayServer(offlineDir);
    try {
      const res = await fetch(replay.url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Hello World');
    } finally {
      await replay.close();
    }

    const fidelity = measureDomFidelity({
      fidelityLevel: 'high-fidelity',
      originalHtml: html,
      targetHtml: html,
      assetsCaptured: 3,
      assetsMissing: 0
    });
    expect(fidelity.structuralSimilarity).toBe(100);
    expect(fidelity.domTextSimilarity).toBe(100);
    expect(fidelity.notMeasured.some((m) => m.includes('pixel_diff'))).toBe(true);
  });

  it('applies implies and version extraction in TechnologyDetectionEngine', async () => {
    const engine = new TechnologyDetectionEngine();
    const report = await engine.analyze('cap_rule_test', {
      rootUrl: 'https://wp.example.org',
      pages: [
        {
          url: 'https://wp.example.org',
          html: '<html><head><meta name="generator" content="WordPress 6.7.1"></head><body><div id="__nuxt"></div></body></html>',
          headers: {}
        }
      ],
      scripts: [],
      stylesheets: [],
      networkUrls: []
    });

    const wp = report.detections.find((d) => d.name === 'WordPress');
    expect(wp?.version).toBe('6.7.1');
    // Nuxt implies Vue
    expect(report.detections.some((d) => d.name === 'Vue')).toBe(true);
  });
});
