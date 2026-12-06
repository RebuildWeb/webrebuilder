import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CaptureOrchestrator } from '../src/capture/orchestrator.js';
import { LanguageDetectionEngine } from '../src/detection/language-engine.js';
import { SecurityError, validateUrlSecurity } from '../src/security/ssrf.js';

describe('End-to-End Multi-Stack Capture & Reconstruction', () => {
  let server: http.Server;
  let baseUrl: string;
  let tempRoot: string;

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webrebuilder-e2e-'));
    server = http.createServer((req, res) => {
      const url = req.url ?? '/';
      if (url.startsWith('/vanilla')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><body><h1>Vanilla App</h1><p>Plain HTML and CSS starter.</p></body></html>');
        return;
      }
      if (url.startsWith('/react-vite')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><body><div id="root" data-reactroot=""><h1>React Vite</h1></div><script type="module" crossorigin src="/assets/index-abc12345.js"></script></body></html>');
        return;
      }
      if (url === '/assets/index-abc12345.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('import { createRoot } from "react-dom/client"; createRoot(document.getElementById("root"));');
        return;
      }
      if (url.startsWith('/vue-vite')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><body><div id="app" data-v-1234abcd><h1>Vue Vite</h1></div><script type="module" crossorigin src="/assets/vue-abc12345.js"></script></body></html>');
        return;
      }
      if (url === '/assets/vue-abc12345.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('const __VUE__ = true; createApp({});');
        return;
      }
      if (url.startsWith('/nuxt')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="en"><body><div id="__nuxt"><h1>Nuxt App</h1></div><script src="/_nuxt/entry.js"></script></body></html>');
        return;
      }
      if (url.startsWith('/wordpress')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Powered-By': 'PHP/8.3' });
        res.end('<!doctype html><html lang="en"><head><meta name="generator" content="WordPress 6.7"></head><body><link rel="stylesheet" href="/wp-content/themes/demo/style.css"><h1>WP Site</h1></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (typeof addr === 'object' && addr) baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('captures and reconstructs Vanilla, React+Vite, Vue+Vite, Nuxt, and WordPress in their native stacks', async () => {
    const orchestrator = new CaptureOrchestrator(tempRoot, {
      allowPrivateNetworkForTest: true,
      allowUnverifiedReconstructionForTest: true
    });
    const cases: Array<{ path: string; expectedAdapter: string; expectedFile: string }> = [
      { path: '/vanilla', expectedAdapter: 'vanilla', expectedFile: 'reconstructed/index.html' },
      { path: '/react-vite', expectedAdapter: 'react-vite', expectedFile: 'reconstructed/src/App.tsx' },
      { path: '/vue-vite', expectedAdapter: 'vue-vite', expectedFile: 'reconstructed/src/App.vue' },
      { path: '/nuxt', expectedAdapter: 'nuxt', expectedFile: 'reconstructed/nuxt.config.ts' },
      { path: '/wordpress', expectedAdapter: 'wordpress', expectedFile: 'reconstructed/functions.php' }
    ];

    for (const c of cases) {
      const job = await orchestrator.createAndRunCapture({
        url: `${baseUrl}${c.path}`,
        maxPages: 1,
        maxDepth: 0,
        reconstruct: true
      });
      expect(job.status).toBe('completed');
      expect(job.reconstruction?.adapterId).toBe(c.expectedAdapter);
      expect(fs.existsSync(path.join(job.workspaceDir, c.expectedFile))).toBe(true);
    }
  });

  it('enforces WEBREBUILDER_ALLOWED_DOMAINS allowlist', async () => {
    await expect(
      validateUrlSecurity('https://unlisted.example.org', { allowedDomains: ['example.com'] })
    ).rejects.toThrow(SecurityError);
  });

  it('detects all 10 target languages via LanguageDetectionEngine', () => {
    const engine = new LanguageDetectionEngine();
    const samples = [
      { code: 'en', html: '<html><body><p>The platform analyzes web technologies and builds projects for developers.</p></body></html>' },
      { code: 'tr', html: '<html><body><p>Bu platform web teknolojilerini analiz eder ve geliştiriciler için proje oluşturur.</p></body></html>' },
      { code: 'de', html: '<html><body><p>Diese Plattform analysiert Webtechnologien und erstellt Projekte für Entwickler.</p></body></html>' },
      { code: 'fr', html: '<html><body><p>Cette plateforme analyse les technologies web et crée des projets pour les développeurs.</p></body></html>' },
      { code: 'es', html: '<html><body><p>Esta plataforma analiza las tecnologías web y crea proyectos para los desarrolladores.</p></body></html>' },
      { code: 'pt', html: '<html><body><p>Esta plataforma analisa as tecnologias da web e cria projetos para os desenvolvedores.</p></body></html>' },
      { code: 'ar', html: '<html dir="rtl"><body><p>تقوم هذه المنصة بتحليل تقنيات الويب وإنشاء مشاريع للمطورين.</p></body></html>' },
      { code: 'ja', html: '<html><body><p>このプラットフォームはウェブ技術を分析し、開発者向けのプロジェクトを生成します。</p></body></html>' },
      { code: 'zh', html: '<html><body><p>该平台分析网络技术并为开发人员生成项目结构。</p></body></html>' },
      { code: 'ru', html: '<html><body><p>Эта платформа анализирует веб-технологии и создаёт проекты для разработчиков.</p></body></html>' }
    ];

    const report = engine.analyzePages(
      'cap_10_langs',
      samples.map((s) => ({ url: `https://example.com/${s.code}/`, html: s.html }))
    );

    for (let i = 0; i < samples.length; i++) {
      expect(report.pages[i]?.detectedCode).toBe(samples[i]!.code);
    }
  });
});
