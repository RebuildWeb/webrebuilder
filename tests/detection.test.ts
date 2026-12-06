import { describe, expect, it } from 'vitest';
import { LanguageDetectionEngine } from '../src/detection/language-engine.js';
import { TechnologyDetectionEngine } from '../src/detection/technology-engine.js';

describe('Technology Detection Engine', () => {
  const engine = new TechnologyDetectionEngine();

  it('detects Next.js + React + Tailwind + Vercel with evidence and leaves unknown backend as UNKNOWN', async () => {
    const report = await engine.analyze('cap_test_next', {
      rootUrl: 'https://example.com',
      pages: [
        {
          url: 'https://example.com',
          html: `<!doctype html><html><head></head><body><div id="__next" class="flex px-4 bg-slate-900">Hello</div><script id="__NEXT_DATA__" type="application/json">{}</script><script src="/_next/static/chunks/main.js"></script></body></html>`,
          headers: { 'x-vercel-id': 'iad1::abc', 'x-powered-by': 'Next.js' }
        }
      ],
      scripts: [{ url: 'https://example.com/_next/static/chunks/main.js', content: 'createRoot()' }],
      stylesheets: [{ url: 'https://example.com/app.css', content: '--tw-ring-color: #38bdf8;' }],
      networkUrls: []
    });

    expect(report.primaryStack.metaFramework).toBe('Next.js');
    expect(report.primaryStack.frontend).toBe('React');
    expect(report.primaryStack.styling).toBe('Tailwind CSS');
    expect(report.primaryStack.backend).toBe('UNKNOWN');
    expect(report.primaryStack.database).toBe('UNKNOWN');

    const nextDet = report.detections.find((d) => d.name === 'Next.js');
    expect(nextDet?.status).toBe('confirmed');
    expect(nextDet?.evidence.length).toBeGreaterThanOrEqual(2);
  });

  it('detects WordPress and PHP when headers and wp-content paths are present', async () => {
    const report = await engine.analyze('cap_test_wp', {
      rootUrl: 'https://wp.example.com',
      pages: [
        {
          url: 'https://wp.example.com',
          html: `<html><head><meta name="generator" content="WordPress 6.7"></head><body><link rel="stylesheet" href="/wp-content/themes/demo/style.css"></body></html>`,
          headers: { 'x-powered-by': 'PHP/8.3', 'set-cookie': 'PHPSESSID=xyz' }
        }
      ],
      scripts: [],
      stylesheets: [],
      networkUrls: []
    });

    expect(report.primaryStack.cms).toBe('WordPress');
    expect(report.primaryStack.backend).toBe('PHP');
  });
});

describe('Language Detection Engine', () => {
  const langEngine = new LanguageDetectionEngine();

  it('detects multiple languages per page including RTL Arabic', () => {
    const report = langEngine.analyzePages('cap_lang', [
      {
        url: 'https://example.com/en/',
        html: '<html lang="en"><body><p>This is an English page for developers and software teams.</p></body></html>'
      },
      {
        url: 'https://example.com/tr/',
        html: '<html lang="tr"><body><p>Bu sayfa yazılım geliştiriciler ve takımlar için Türkçe olarak hazırlanmıştır.</p></body></html>'
      },
      {
        url: 'https://example.com/de/',
        html: '<html lang="de"><body><p>Dies ist eine deutsche Seite für Entwickler und Software-Teams.</p></body></html>'
      },
      {
        url: 'https://example.com/ar/',
        html: '<html lang="ar" dir="rtl"><body><p>هذه صفحة باللغة العربية للمطورين وفرق البرمجيات الحديثة.</p></body></html>'
      }
    ]);

    expect(report.internationalization.enabled).toBe(true);
    expect(report.internationalization.routing).toBe('subpath');
    expect(report.supportedLanguages.map((l) => l.code)).toEqual(['en', 'tr', 'de', 'ar']);
    const arPage = report.pages.find((p) => p.url.endsWith('/ar/'));
    expect(arPage?.direction).toBe('rtl');
    expect(arPage?.detectedCode).toBe('ar');
  });

  it('marks very short pages without text as uncertain', () => {
    const report = langEngine.analyzePages('cap_short', [
      { url: 'https://example.com/empty', html: '<html><body><p>Hi</p></body></html>' }
    ]);
    expect(report.pages[0]?.uncertain).toBe(true);
  });
});
