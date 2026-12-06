import type {
  DetectionConfidenceStatus,
  DetectionContext,
  DetectionEvidence,
  TechnologyCategory,
  TechnologyConflict,
  TechnologyDetection,
  TechnologyDetector,
  TechnologyReport
} from '../types/technology.js';

interface FingerprintSignal {
  source: DetectionEvidence['source'];
  weight: number;
  description: string;
  test: (ctx: DetectionContext) => { matched: boolean; url?: string; observedValue?: string };
}

interface TechnologyRule {
  id: string;
  name: string;
  category: TechnologyCategory;
  sourceNote?: string;
  implies?: string[];
  requires?: string[];
  excludes?: string[];
  versionExtractor?: (ctx: DetectionContext) => string | undefined;
  limitations?: string[];
  signals: FingerprintSignal[];
}

export function classifyConfidence(score: number): DetectionConfidenceStatus {
  if (score >= 90) return 'confirmed';
  if (score >= 75) return 'probable';
  if (score >= 50) return 'possible';
  return 'unknown';
}

function anyPageHeader(ctx: DetectionContext, headerName: string, pattern: RegExp) {
  for (const page of ctx.pages) {
    const val = page.headers[headerName.toLowerCase()];
    if (val && pattern.test(val)) {
      return { matched: true, url: page.url, observedValue: `${headerName}: ${val}` };
    }
  }
  return { matched: false };
}

function anyHtml(ctx: DetectionContext, pattern: RegExp, label: string) {
  for (const page of ctx.pages) {
    const match = page.html.match(pattern);
    if (match) {
      return { matched: true, url: page.url, observedValue: `${label}: ${match[0].slice(0, 100)}` };
    }
  }
  return { matched: false };
}

function anyScriptSrc(ctx: DetectionContext, pattern: RegExp) {
  for (const s of ctx.scripts) {
    if (pattern.test(s.url)) {
      return { matched: true, url: s.url, observedValue: s.url };
    }
  }
  for (const page of ctx.pages) {
    const m = page.html.match(new RegExp(`<script[^>]+src=["']([^"']*${pattern.source}[^"']*)["']`, 'i'));
    if (m?.[1]) {
      return { matched: true, url: page.url, observedValue: m[1] };
    }
  }
  return { matched: false };
}

function anyBundleContent(ctx: DetectionContext, pattern: RegExp, label: string) {
  for (const s of ctx.scripts) {
    const m = s.content.match(pattern);
    if (m) {
      return { matched: true, url: s.url, observedValue: `${label}: ${m[0].slice(0, 80)}` };
    }
  }
  return { matched: false };
}

function anyCss(ctx: DetectionContext, pattern: RegExp, label: string) {
  for (const css of ctx.stylesheets) {
    const m = css.content.match(pattern);
    if (m) {
      return { matched: true, url: css.url, observedValue: `${label}: ${m[0].slice(0, 80)}` };
    }
  }
  for (const page of ctx.pages) {
    const m = page.html.match(pattern);
    if (m) {
      return { matched: true, url: page.url, observedValue: `${label}: ${m[0].slice(0, 80)}` };
    }
  }
  return { matched: false };
}

export const BUILTIN_FINGERPRINT_RULES: TechnologyRule[] = [
  {
    id: 'nextjs',
    name: 'Next.js',
    category: 'meta_framework',
    sourceNote: 'Public Next.js App/Pages Router builds emit /_next/static/ chunks and __NEXT_DATA__ or X-Powered-By: Next.js.',
    implies: ['React'],
    signals: [
      { source: 'html_dom', weight: 55, description: '__NEXT_DATA__ script payload', test: (c) => anyHtml(c, /id=["']__NEXT_DATA__["']/, '__NEXT_DATA__') },
      { source: 'script_src', weight: 45, description: '/_next/static/ chunk path', test: (c) => anyScriptSrc(c, /\/_next\/static\//) },
      { source: 'http_header', weight: 40, description: 'X-Powered-By: Next.js header', test: (c) => anyPageHeader(c, 'x-powered-by', /Next\.js/i) }
    ]
  },
  {
    id: 'nuxt',
    name: 'Nuxt',
    category: 'meta_framework',
    sourceNote: 'Public Nuxt builds mount #__nuxt or window.__NUXT__ and serve /_nuxt/ asset bundles.',
    implies: ['Vue'],
    signals: [
      { source: 'html_dom', weight: 55, description: '__NUXT__ / #__nuxt root marker', test: (c) => anyHtml(c, /id=["']__nuxt["']|window\.__NUXT__/, '__nuxt') },
      { source: 'script_src', weight: 45, description: '/_nuxt/ asset path', test: (c) => anyScriptSrc(c, /\/_nuxt\//) }
    ]
  },
  {
    id: 'astro',
    name: 'Astro',
    category: 'meta_framework',
    signals: [
      { source: 'html_meta', weight: 60, description: 'Astro meta generator tag', test: (c) => anyHtml(c, /<meta[^>]+name=["']generator["'][^>]+content=["']Astro/i, 'meta generator') },
      { source: 'html_dom', weight: 45, description: 'astro-island custom element', test: (c) => anyHtml(c, /<astro-island\b/i, 'astro-island') }
    ]
  },
  {
    id: 'sveltekit',
    name: 'SvelteKit',
    category: 'meta_framework',
    signals: [
      { source: 'html_dom', weight: 55, description: '__sveltekit runtime marker', test: (c) => anyHtml(c, /__sveltekit_/, '__sveltekit') },
      { source: 'script_src', weight: 45, description: '/_app/immutable/ bundle path', test: (c) => anyScriptSrc(c, /\/_app\/immutable\//) }
    ]
  },
  {
    id: 'react',
    name: 'React',
    category: 'frontend',
    signals: [
      { source: 'html_dom', weight: 40, description: 'data-reactroot or #root with React markers', test: (c) => anyHtml(c, /data-reactroot|__REACT_DEVTOOLS_GLOBAL_HOOK__/, 'React DOM marker') },
      { source: 'bundle_content', weight: 55, description: 'React runtime signature in script bundle', test: (c) => anyBundleContent(c, /react\.production\.min|__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED|createRoot\(/, 'React bundle') },
      { source: 'script_src', weight: 45, description: 'react / react-dom script reference', test: (c) => anyScriptSrc(c, /react(-dom)?(\.production|\.development)?\.js/i) },
      { source: 'html_dom', weight: 50, description: 'Next.js implied React runtime', test: (c) => anyHtml(c, /id=["']__NEXT_DATA__["']/, '__NEXT_DATA__') }
    ]
  },
  {
    id: 'vue',
    name: 'Vue',
    category: 'frontend',
    signals: [
      { source: 'html_dom', weight: 50, description: 'Vue scoped CSS attribute data-v-*', test: (c) => anyHtml(c, /\sdata-v-[a-f0-9]{6,10}/i, 'data-v-*') },
      { source: 'bundle_content', weight: 50, description: 'Vue runtime signature', test: (c) => anyBundleContent(c, /__VUE__|createApp\(|Vue\.version/, 'Vue bundle') },
      { source: 'html_dom', weight: 50, description: 'Nuxt implied Vue runtime', test: (c) => anyHtml(c, /id=["']__nuxt["']/, '__nuxt') }
    ]
  },
  {
    id: 'angular',
    name: 'Angular',
    category: 'frontend',
    signals: [
      { source: 'html_dom', weight: 55, description: 'ng-version attribute on root component', test: (c) => anyHtml(c, /\sng-version=["'][^"']+["']/, 'ng-version') },
      { source: 'html_dom', weight: 40, description: '_nghost / _ngcontent encapsulation markers', test: (c) => anyHtml(c, /_nghost-|_ngcontent-/, 'ng encapsulation') }
    ]
  },
  {
    id: 'svelte',
    name: 'Svelte',
    category: 'frontend',
    signals: [
      { source: 'html_dom', weight: 50, description: 'svelte-* scoped class signature', test: (c) => anyHtml(c, /class=["'][^"']*svelte-[a-z0-9]+/i, 'svelte-* class') },
      { source: 'html_dom', weight: 50, description: '__sveltekit implied Svelte runtime', test: (c) => anyHtml(c, /__sveltekit_/, '__sveltekit') }
    ]
  },
  {
    id: 'alpinejs',
    name: 'Alpine.js',
    category: 'frontend',
    signals: [
      { source: 'html_dom', weight: 55, description: 'Alpine directives (x-data / x-bind / x-on)', test: (c) => anyHtml(c, /\sx-data=["']/, 'x-data') },
      { source: 'script_src', weight: 45, description: 'alpinejs script reference', test: (c) => anyScriptSrc(c, /alpinejs/i) }
    ]
  },
  {
    id: 'vite',
    name: 'Vite',
    category: 'build_tool',
    signals: [
      { source: 'script_src', weight: 60, description: '/@vite/client or /assets/index-*.js module script', test: (c) => anyHtml(c, /type=["']module["'][^>]+src=["'][^"']*(\/@vite\/client|\/assets\/[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{6,}\.js)/, 'Vite module script') },
      { source: 'html_dom', weight: 35, description: 'type="module" crossorigin script', test: (c) => anyHtml(c, /<script[^>]+type=["']module["'][^>]+crossorigin/i, 'module crossorigin') }
    ]
  },
  {
    id: 'webpack',
    name: 'Webpack',
    category: 'build_tool',
    signals: [
      { source: 'bundle_content', weight: 65, description: 'webpackChunk / __webpack_require__ runtime', test: (c) => anyBundleContent(c, /__webpack_require__|webpackChunk/, 'webpack runtime') }
    ]
  },
  {
    id: 'tailwind',
    name: 'Tailwind CSS',
    category: 'css_framework',
    signals: [
      { source: 'css_pattern', weight: 55, description: 'Tailwind CSS custom properties (--tw-*)', test: (c) => anyCss(c, /--tw-(ring|shadow|translate|rotate|scale)-/, '--tw-* variables') },
      { source: 'html_dom', weight: 40, description: 'Tailwind utility class cluster', test: (c) => anyHtml(c, /class=["'][^"']*\b(flex|grid)\b[^"']*\b(px-\d+|py-\d+|bg-[a-z]+-\d{3}|text-[a-z]+-\d{3})\b/, 'Tailwind utility classes') }
    ]
  },
  {
    id: 'bootstrap',
    name: 'Bootstrap',
    category: 'css_framework',
    signals: [
      { source: 'css_pattern', weight: 55, description: 'Bootstrap CSS variable prefix (--bs-*)', test: (c) => anyCss(c, /--bs-(blue|primary|body-bg|gutter-x)/, '--bs-* variables') },
      { source: 'script_src', weight: 40, description: 'bootstrap.bundle / bootstrap.min.js', test: (c) => anyScriptSrc(c, /bootstrap(\.bundle)?(\.min)?\.js/i) }
    ]
  },
  {
    id: 'wordpress',
    name: 'WordPress',
    category: 'cms',
    sourceNote: 'WordPress themes and core assets are served under /wp-content/ and /wp-includes/ and optionally declare a meta generator.',
    versionExtractor: (c) => {
      for (const p of c.pages) {
        const m = p.html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']WordPress\s+([0-9]+(?:\.[0-9]+)*)["']/i);
        if (m?.[1]) return m[1];
      }
      return undefined;
    },
    limitations: ['WordPress detection from public HTML/assets does not expose server-side PHP plugins or database contents.'],
    signals: [
      { source: 'html_dom', weight: 50, description: '/wp-content/ or /wp-includes/ asset paths', test: (c) => anyHtml(c, /\/wp-(content|includes)\//, '/wp-content/') },
      { source: 'html_meta', weight: 45, description: 'WordPress meta generator', test: (c) => anyHtml(c, /<meta[^>]+name=["']generator["'][^>]+content=["']WordPress/i, 'meta generator') }
    ]
  },
  {
    id: 'shopify',
    name: 'Shopify',
    category: 'ecommerce',
    signals: [
      { source: 'html_dom', weight: 55, description: 'cdn.shopify.com asset host or Shopify.theme', test: (c) => anyHtml(c, /cdn\.shopify\.com|Shopify\.theme/, 'Shopify CDN/theme') },
      { source: 'http_header', weight: 40, description: 'X-ShopId header', test: (c) => anyPageHeader(c, 'x-shopid', /.+/) }
    ]
  },
  {
    id: 'typescript',
    name: 'TypeScript',
    category: 'language',
    signals: [
      { source: 'script_src', weight: 75, description: '.ts or .tsx source file reference', test: (c) => anyScriptSrc(c, /\.tsx?(\?|$)/) }
    ]
  },
  {
    id: 'php',
    name: 'PHP',
    category: 'backend',
    limitations: ['Only surface-level PHP indicators (headers or .php routes) are observable; server source code is never accessible.'],
    signals: [
      { source: 'http_header', weight: 60, description: 'X-Powered-By: PHP header', test: (c) => anyPageHeader(c, 'x-powered-by', /PHP/i) },
      { source: 'cookie', weight: 35, description: 'PHPSESSID cookie header', test: (c) => anyPageHeader(c, 'set-cookie', /PHPSESSID/i) }
    ]
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    category: 'hosting_cdn',
    signals: [
      { source: 'http_header', weight: 60, description: 'Server: cloudflare or CF-RAY header', test: (c) => anyPageHeader(c, 'server', /cloudflare/i) },
      { source: 'http_header', weight: 40, description: 'cf-ray response header', test: (c) => anyPageHeader(c, 'cf-ray', /.+/) }
    ]
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'hosting_cdn',
    signals: [
      { source: 'http_header', weight: 60, description: 'x-vercel-id response header', test: (c) => anyPageHeader(c, 'x-vercel-id', /.+/) },
      { source: 'http_header', weight: 40, description: 'Server: Vercel header', test: (c) => anyPageHeader(c, 'server', /vercel/i) }
    ]
  },
  {
    id: 'i18next',
    name: 'i18next',
    category: 'i18n',
    signals: [
      { source: 'bundle_content', weight: 70, description: 'i18next runtime marker', test: (c) => anyBundleContent(c, /\bi18next\b|i18nextBrowserLanguageDetector/, 'i18next') }
    ]
  }
];

export class LocalFingerprintDetector implements TechnologyDetector {
  id = 'local-fingerprint-engine';
  name = 'Local Wappalyzer-Style Fingerprint Engine';

  constructor(private readonly rules: TechnologyRule[] = BUILTIN_FINGERPRINT_RULES) {}

  async detect(context: DetectionContext): Promise<TechnologyDetection[]> {
    const results: TechnologyDetection[] = [];

    for (const rule of this.rules) {
      let score = 0;
      const evidence: DetectionEvidence[] = [];

      for (const signal of rule.signals) {
        const outcome = signal.test(context);
        if (outcome.matched) {
          score += signal.weight;
          evidence.push({
            source: signal.source,
            description: signal.description,
            ...(outcome.url ? { url: outcome.url } : {}),
            ...(outcome.observedValue ? { observedValue: outcome.observedValue } : {})
          });
        }
      }

      if (evidence.length > 0) {
        const clamped = Math.min(100, score);
        const version = rule.versionExtractor?.(context);
        results.push({
          name: rule.name,
          category: rule.category,
          ...(version ? { version } : {}),
          confidence: clamped,
          status: classifyConfidence(clamped),
          evidence,
          ...(rule.limitations ? { limitations: rule.limitations } : {})
        });
      }
    }

    // Apply implies / requires / excludes relationships
    const detectedByName = new Map(results.map((r) => [r.name, r]));
    for (const rule of this.rules) {
      const self = detectedByName.get(rule.name);
      if (!self) continue;
      if (rule.requires && !rule.requires.every((req) => detectedByName.has(req))) {
        detectedByName.delete(rule.name);
        continue;
      }
      if (rule.excludes && rule.excludes.some((exc) => detectedByName.has(exc))) {
        detectedByName.delete(rule.name);
        continue;
      }
      if (rule.implies) {
        for (const impliedName of rule.implies) {
          if (!detectedByName.has(impliedName)) {
            const impliedRule = this.rules.find((r) => r.name === impliedName);
            if (impliedRule) {
              detectedByName.set(impliedName, {
                name: impliedRule.name,
                category: impliedRule.category,
                confidence: Math.min(90, self.confidence),
                status: classifyConfidence(Math.min(90, self.confidence)),
                evidence: [
                  {
                    source: 'manifest',
                    description: `Implied by confirmed/probable ${rule.name}`
                  }
                ]
              });
            }
          }
        }
      }
    }
    const finalResults = [...detectedByName.values()];

    // JavaScript is always present if any script tag or script asset exists
    if (context.scripts.length > 0 || context.pages.some((p) => /<script\b/i.test(p.html))) {
      finalResults.push({
        name: 'JavaScript',
        category: 'language',
        confidence: 95,
        status: 'confirmed',
        evidence: [
          {
            source: 'html_dom',
            description: 'Script tags or external JavaScript bundles captured'
          }
        ]
      });
    }

    return finalResults.sort((a, b) => b.confidence - a.confidence);
  }
}

export class TechnologyDetectionEngine {
  private readonly detectors: TechnologyDetector[] = [new LocalFingerprintDetector()];

  registerDetector(detector: TechnologyDetector): void {
    this.detectors.push(detector);
  }

  async analyze(captureId: string, context: DetectionContext): Promise<TechnologyReport> {
    const allDetections: TechnologyDetection[] = [];
    for (const detector of this.detectors) {
      const found = await detector.detect(context);
      allDetections.push(...found);
    }

    const byCategory = (cat: TechnologyCategory) =>
      allDetections.filter((d) => d.category === cat && d.confidence >= 50);

    const conflicts: TechnologyConflict[] = [];
    const frontends = byCategory('frontend');
    if (frontends.length > 1) {
      conflicts.push({
        category: 'frontend',
        candidates: frontends.map((f) => f.name),
        reason: 'Multiple frontend framework signals detected across captured pages.'
      });
    }

    const pickTop = (cat: TechnologyCategory, fallback = 'UNKNOWN') =>
      byCategory(cat)[0]?.name ?? fallback;

    return {
      captureId,
      rootUrl: context.rootUrl,
      generatedAt: new Date().toISOString(),
      detections: allDetections,
      conflicts,
      primaryStack: {
        frontend: pickTop('frontend', 'Vanilla HTML/CSS/JS'),
        metaFramework: pickTop('meta_framework', 'None'),
        language: pickTop('language', 'HTML/CSS/JS'),
        styling: pickTop('css_framework', 'Custom CSS'),
        backend: pickTop('backend', 'UNKNOWN'),
        database: pickTop('database', 'UNKNOWN'),
        buildTool: pickTop('build_tool', 'UNKNOWN'),
        cms: pickTop('cms', 'None')
      },
      notes: [
        'Backend languages and databases are marked UNKNOWN unless direct HTTP or DOM evidence was observed.',
        'Confidence scores represent calibrated rule weights, not statistical probabilities.'
      ]
    };
  }
}
