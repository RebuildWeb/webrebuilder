import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { resolveSafeWorkspacePath } from '../security/ssrf.js';
import type { LanguageReport } from '../types/language.js';
import type { DesignSystemReport, ReconstructionResult } from '../types/reconstruction.js';
import type { TechnologyReport } from '../types/technology.js';

export interface ReconstructionInput {
  captureId: string;
  workspaceDir: string;
  technologyReport: TechnologyReport;
  languageReport: LanguageReport;
  designSystem: DesignSystemReport;
  pages: Array<{ url: string; html: string }>;
  targetStackOverride?: string;
}

export interface ProjectGeneratorAdapter {
  id: string;
  name: string;
  matches(tech: TechnologyReport): boolean;
  generate(input: ReconstructionInput): Promise<ReconstructionResult>;
}

function writeOut(workspaceDir: string, relPath: string, content: string): string {
  const full = resolveSafeWorkspacePath(workspaceDir, path.posix.join('reconstructed', relPath));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return path.posix.join('reconstructed', relPath);
}

function urlToRouteSlug(urlStr: string): string {
  try {
    const pathname = new URL(urlStr).pathname.replace(/^\/+|\/+$/g, '');
    if (!pathname) return '';
    return pathname
      .split('/')
      .map((s) => s.replace(/[^a-zA-Z0-9_-]/g, '-'))
      .filter(Boolean)
      .join('/');
  } catch {
    return '';
  }
}

function extractPageSummary(page: { url: string; html: string }) {
  const $ = cheerio.load(page.html);
  const title = $('title').first().text().trim() || 'Reconstructed Page';
  const h1 = $('h1').first().text().trim() || title;
  $('script, style').remove();
  const bodySnippet = $('main, body').first().text().replace(/\s+/g, ' ').trim().slice(0, 400);
  return { title, h1, bodySnippet };
}

function extractMainSummary(pages: Array<{ url: string; html: string }>) {
  const home = pages[0];
  if (!home) {
    return { title: 'Reconstructed Site', h1: 'Reconstructed Project', navLinks: [] as string[], bodySnippet: '' };
  }
  const $ = cheerio.load(home.html);
  const title = $('title').first().text().trim() || 'Reconstructed Site';
  const h1 = $('h1').first().text().trim() || title;
  const navLinks: string[] = [];
  $('nav a').each((_i, el) => {
    const t = $(el).text().trim();
    if (t) navLinks.push(t);
  });
  $('script, style').remove();
  const bodySnippet = $('main, body').first().text().replace(/\s+/g, ' ').trim().slice(0, 400);
  return { title, h1, navLinks: navLinks.slice(0, 8), bodySnippet };
}

function buildLocalesFiles(workspaceDir: string, languageReport: LanguageReport, summary: ReturnType<typeof extractMainSummary>): string[] {
  const files: string[] = [];
  const locales = languageReport.supportedLanguages.length > 0
    ? languageReport.supportedLanguages
    : [{ code: 'en', locale: 'en', name: 'English', direction: 'ltr' as const, routes: ['/'] }];

  for (const loc of locales) {
    const payload = {
      locale: loc.locale,
      language: loc.name,
      direction: loc.direction,
      title: summary.title,
      heading: summary.h1,
      status: 'GENERATED_PLACEHOLDER_FROM_CAPTURE'
    };
    files.push(writeOut(workspaceDir, `locales/${loc.code}.json`, JSON.stringify(payload, null, 2)));
  }
  return files;
}

const nextjsAdapter: ProjectGeneratorAdapter = {
  id: 'nextjs',
  name: 'Next.js App Router Adapter',
  matches: (tech) => tech.detections.some((d) => d.name === 'Next.js' && d.confidence >= 50),
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    const primaryLang = input.languageReport.primaryLanguage.code || 'en';
    const isRtl = input.languageReport.supportedLanguages.some((l) => l.code === primaryLang && l.direction === 'rtl');

    files.push(
      writeOut(
        input.workspaceDir,
        'package.json',
        JSON.stringify(
          {
            name: `reconstructed-${input.captureId}`,
            private: true,
            scripts: { dev: 'next dev', build: 'next build', start: 'next start' },
            dependencies: { next: '^15.2.0', react: '^19.0.0', 'react-dom': '^19.0.0' },
            devDependencies: { typescript: '^5.8.0', '@types/react': '^19.0.0', '@types/node': '^22.0.0' }
          },
          null,
          2
        )
      )
    );
    files.push(writeOut(input.workspaceDir, 'next.config.mjs', 'export default { reactStrictMode: true };\n'));
    files.push(
      writeOut(
        input.workspaceDir,
        'src/app/layout.tsx',
        `import type { ReactNode } from 'react';\nimport './globals.css';\n\nexport const metadata = { title: ${JSON.stringify(summary.title)} };\n\nexport default function RootLayout({ children }: { children: ReactNode }) {\n  return (\n    <html lang="${primaryLang}" dir="${isRtl ? 'rtl' : 'ltr'}">\n      <body>{children}</body>\n    </html>\n  );\n}\n`
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'src/app/globals.css',
        `:root {\n  --primary: ${input.designSystem.colors.primary[0] ?? '#0ea5e9'};\n}\nbody { font-family: ${input.designSystem.typography.fontFamilies[0] ?? 'system-ui, sans-serif'}; margin: 0; padding: 2rem; }\n`
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'src/app/page.tsx',
        `export default function HomePage() {\n  return (\n    <main>\n      <h1>${summary.h1.replace(/</g, '&lt;')}</h1>\n      <p>Reconstructed Next.js starter preserving detected stack and ${input.languageReport.supportedLanguages.length} locale(s).</p>\n    </main>\n  );\n}\n`
      )
    );
    for (const extraPage of input.pages.slice(1)) {
      const slug = urlToRouteSlug(extraPage.url);
      if (!slug) continue;
      const pSum = extractPageSummary(extraPage);
      files.push(
        writeOut(
          input.workspaceDir,
          `src/app/${slug}/page.tsx`,
          `export default function Page() {\n  return (\n    <main>\n      <h1>${pSum.h1.replace(/</g, '&lt;')}</h1>\n      <p>${pSum.bodySnippet.replace(/</g, '&lt;')}</p>\n    </main>\n  );\n}\n`
        )
      );
    }
    files.push(...buildLocalesFiles(input.workspaceDir, input.languageReport, summary));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'Next.js',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: ['Server-side Next.js API routes and private data loaders are not directly recoverable from public HTML.'],
      generatedAt: new Date().toISOString()
    };
  }
};

const reactViteAdapter: ProjectGeneratorAdapter = {
  id: 'react-vite',
  name: 'React + Vite Adapter',
  matches: (tech) =>
    tech.detections.some((d) => d.name === 'React' && d.confidence >= 50) &&
    !tech.detections.some((d) => d.name === 'Next.js' && d.confidence >= 50),
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    const primaryLang = input.languageReport.primaryLanguage.code || 'en';

    files.push(
      writeOut(
        input.workspaceDir,
        'package.json',
        JSON.stringify(
          {
            name: `reconstructed-${input.captureId}`,
            private: true,
            type: 'module',
            scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
            dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
            devDependencies: { '@vitejs/plugin-react': '^4.3.4', typescript: '^5.8.0', vite: '^6.2.0' }
          },
          null,
          2
        )
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'index.html',
        `<!doctype html>\n<html lang="${primaryLang}">\n<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${summary.title}</title></head>\n<body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>\n</html>\n`
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'src/main.tsx',
        `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App';\n\ncreateRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);\n`
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'src/App.tsx',
        `export default function App() {\n  return <main><h1>${summary.h1.replace(/</g, '&lt;')}</h1></main>;\n}\n`
      )
    );
    for (const extraPage of input.pages.slice(1)) {
      const slug = urlToRouteSlug(extraPage.url);
      if (!slug) continue;
      const pSum = extractPageSummary(extraPage);
      files.push(
        writeOut(
          input.workspaceDir,
          `src/pages/${slug}.tsx`,
          `export default function Page() {\n  return <main><h1>${pSum.h1.replace(/</g, '&lt;')}</h1><p>${pSum.bodySnippet.replace(/</g, '&lt;')}</p></main>;\n}\n`
        )
      );
    }
    files.push(...buildLocalesFiles(input.workspaceDir, input.languageReport, summary));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'React + Vite',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: ['Minified React component trees are reconstructed as clean modular stubs rather than exact original JSX.'],
      generatedAt: new Date().toISOString()
    };
  }
};

const vueViteAdapter: ProjectGeneratorAdapter = {
  id: 'vue-vite',
  name: 'Vue + Vite Adapter',
  matches: (tech) =>
    tech.detections.some((d) => d.name === 'Vue' && d.confidence >= 50) &&
    !tech.detections.some((d) => d.name === 'Nuxt' && d.confidence >= 50),
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    files.push(
      writeOut(
        input.workspaceDir,
        'package.json',
        JSON.stringify(
          {
            name: `reconstructed-${input.captureId}`,
            private: true,
            type: 'module',
            scripts: { dev: 'vite', build: 'vite build' },
            dependencies: { vue: '^3.5.13' },
            devDependencies: { '@vitejs/plugin-vue': '^5.2.1', vite: '^6.2.0' }
          },
          null,
          2
        )
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'src/App.vue',
        `<template>\n  <main><h1>${summary.h1.replace(/</g, '&lt;')}</h1></main>\n</template>\n`
      )
    );
    for (const extraPage of input.pages.slice(1)) {
      const slug = urlToRouteSlug(extraPage.url);
      if (!slug) continue;
      const pSum = extractPageSummary(extraPage);
      files.push(
        writeOut(
          input.workspaceDir,
          `src/pages/${slug}.vue`,
          `<template>\n  <main><h1>${pSum.h1.replace(/</g, '&lt;')}</h1><p>${pSum.bodySnippet.replace(/</g, '&lt;')}</p></main>\n</template>\n`
        )
      );
    }
    files.push(...buildLocalesFiles(input.workspaceDir, input.languageReport, summary));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'Vue + Vite',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: ['Compiled Vue SFC templates are scaffolded from observed DOM structure.'],
      generatedAt: new Date().toISOString()
    };
  }
};

const nuxtAdapter: ProjectGeneratorAdapter = {
  id: 'nuxt',
  name: 'Nuxt Adapter',
  matches: (tech) => tech.detections.some((d) => d.name === 'Nuxt' && d.confidence >= 50),
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    files.push(
      writeOut(
        input.workspaceDir,
        'package.json',
        JSON.stringify(
          {
            name: `reconstructed-${input.captureId}`,
            private: true,
            scripts: { dev: 'nuxt dev', build: 'nuxt build' },
            dependencies: { nuxt: '^3.15.0', vue: '^3.5.13' }
          },
          null,
          2
        )
      )
    );
    files.push(writeOut(input.workspaceDir, 'nuxt.config.ts', 'export default defineNuxtConfig({ compatibilityDate: "2025-01-01" });\n'));
    files.push(writeOut(input.workspaceDir, 'app.vue', `<template><NuxtPage /></template>\n`));
    files.push(writeOut(input.workspaceDir, 'pages/index.vue', `<template><main><h1>${summary.h1.replace(/</g, '&lt;')}</h1></main></template>\n`));
    for (const extraPage of input.pages.slice(1)) {
      const slug = urlToRouteSlug(extraPage.url);
      if (!slug) continue;
      const pSum = extractPageSummary(extraPage);
      files.push(
        writeOut(
          input.workspaceDir,
          `pages/${slug}.vue`,
          `<template><main><h1>${pSum.h1.replace(/</g, '&lt;')}</h1><p>${pSum.bodySnippet.replace(/</g, '&lt;')}</p></main></template>\n`
        )
      );
    }
    files.push(...buildLocalesFiles(input.workspaceDir, input.languageReport, summary));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'Nuxt',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: ['Nuxt Nitro server routes are not observable from client HTML.'],
      generatedAt: new Date().toISOString()
    };
  }
};

const wordpressAdapter: ProjectGeneratorAdapter = {
  id: 'wordpress',
  name: 'WordPress Theme Skeleton Adapter',
  matches: (tech) => tech.detections.some((d) => d.name === 'WordPress' && d.confidence >= 50),
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    files.push(
      writeOut(
        input.workspaceDir,
        'style.css',
        `/*\nTheme Name: Reconstructed Theme (${input.captureId})\nDescription: WordPress theme skeleton generated from public markup.\nVersion: 0.1.0\n*/\n`
      )
    );
    files.push(writeOut(input.workspaceDir, 'functions.php', `<?php\n// Enqueue reconstructed theme styles\nadd_action('wp_enqueue_scripts', function() {\n  wp_enqueue_style('theme-style', get_stylesheet_uri());\n});\n`));
    files.push(writeOut(input.workspaceDir, 'index.php', `<?php get_header(); ?>\n<main><h1><?php bloginfo('name'); ?></h1><p>${summary.h1.replace(/</g, '&lt;')}</p></main>\n<?php get_footer(); ?>\n`));
    files.push(writeOut(input.workspaceDir, 'header.php', `<!DOCTYPE html>\n<html <?php language_attributes(); ?>>\n<head><meta charset="<?php bloginfo('charset'); ?>"><?php wp_head(); ?></head>\n<body <?php body_class(); ?>>\n`));
    files.push(writeOut(input.workspaceDir, 'footer.php', `<?php wp_footer(); ?>\n</body>\n</html>\n`));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'WordPress',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: ['WordPress database contents, PHP plugins, and wp-admin configuration cannot be extracted from public URLs.'],
      generatedAt: new Date().toISOString()
    };
  }
};

const vanillaAdapter: ProjectGeneratorAdapter = {
  id: 'vanilla',
  name: 'Vanilla HTML/CSS/JS Adapter',
  matches: () => true,
  async generate(input) {
    const summary = extractMainSummary(input.pages);
    const files: string[] = [];
    const primaryLang = input.languageReport.primaryLanguage.code || 'en';
    const isRtl = input.languageReport.supportedLanguages.some((l) => l.code === primaryLang && l.direction === 'rtl');

    files.push(
      writeOut(
        input.workspaceDir,
        'index.html',
        `<!DOCTYPE html>\n<html lang="${primaryLang}" dir="${isRtl ? 'rtl' : 'ltr'}">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>${summary.title}</title>\n  <link rel="stylesheet" href="./styles/main.css">\n</head>\n<body>\n  <main>\n    <h1>${summary.h1.replace(/</g, '&lt;')}</h1>\n    <p>${summary.bodySnippet.replace(/</g, '&lt;')}</p>\n  </main>\n  <script src="./scripts/main.js"></script>\n</body>\n</html>\n`
      )
    );
    files.push(
      writeOut(
        input.workspaceDir,
        'styles/main.css',
        `:root {\n  --primary: ${input.designSystem.colors.primary[0] ?? '#0ea5e9'};\n}\nbody { font-family: ${input.designSystem.typography.fontFamilies[0] ?? 'system-ui, sans-serif'}; margin: 0; padding: 2rem; }\n`
      )
    );
    for (const extraPage of input.pages.slice(1)) {
      const slug = urlToRouteSlug(extraPage.url);
      if (!slug) continue;
      const pSum = extractPageSummary(extraPage);
      files.push(
        writeOut(
          input.workspaceDir,
          `pages/${slug}/index.html`,
          `<!DOCTYPE html>\n<html lang="${primaryLang}">\n<head><meta charset="utf-8"><title>${pSum.title}</title></head>\n<body><main><h1>${pSum.h1.replace(/</g, '&lt;')}</h1><p>${pSum.bodySnippet.replace(/</g, '&lt;')}</p></main></body>\n</html>\n`
        )
      );
    }
    files.push(writeOut(input.workspaceDir, 'scripts/main.js', `// Reconstructed client entry point\nconsole.log('Reconstructed project loaded');\n`));
    files.push(...buildLocalesFiles(input.workspaceDir, input.languageReport, summary));

    return {
      captureId: input.captureId,
      adapterId: this.id,
      adapterName: this.name,
      detectedStack: 'Vanilla HTML/CSS/JS',
      outputDir: 'reconstructed',
      generatedFiles: files,
      preservedLocales: input.languageReport.supportedLanguages.map((l) => l.code),
      limitations: [],
      generatedAt: new Date().toISOString()
    };
  }
};

export class ProjectBuilderRegistry {
  private readonly adapters: ProjectGeneratorAdapter[] = [
    nextjsAdapter,
    nuxtAdapter,
    wordpressAdapter,
    reactViteAdapter,
    vueViteAdapter,
    vanillaAdapter
  ];

  selectAdapter(tech: TechnologyReport, override?: string): ProjectGeneratorAdapter {
    if (override) {
      const explicit = this.adapters.find((a) => a.id === override);
      if (explicit) return explicit;
    }
    return this.adapters.find((a) => a.matches(tech)) ?? vanillaAdapter;
  }

  async reconstruct(input: ReconstructionInput): Promise<ReconstructionResult> {
    const adapter = this.selectAdapter(input.technologyReport, input.targetStackOverride);
    const result = await adapter.generate(input);
    const noticePath = writeOut(
      input.workspaceDir,
      'RECONSTRUCTION_NOTICE.md',
      `# Approximate Reconstruction Notice\n\nThis directory (\`reconstructed/\`) contains an **approximate project scaffold** generated by WebRebuilder from publicly observable HTML, CSS, and client-side assets.\n\n- **Not Original Source:** Original compiled/minified frontend bundles and server-side templates (PHP, Liquid, Next.js server actions, private APIs) are not recovered.\n- **Adapter Selected:** ${result.adapterName} (\`${result.adapterId}\`)\n- **Capture ID:** \`${input.captureId}\`\n- **Original Captured Files:** Stored unmodified in \`../original/\`.\n`
    );
    result.generatedFiles.push(noticePath);
    return result;
  }
}
