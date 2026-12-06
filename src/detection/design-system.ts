import * as cheerio from 'cheerio';
import type { DesignSystemReport } from '../types/reconstruction.js';

function uniqueMatches(sources: string[], regex: RegExp, limit = 20): string[] {
  const seen = new Set<string>();
  for (const src of sources) {
    const matches = src.match(regex) ?? [];
    for (const m of matches) {
      seen.add(m.trim());
      if (seen.size >= limit) return [...seen];
    }
  }
  return [...seen];
}

export function extractDesignSystem(
  captureId: string,
  pages: Array<{ url: string; html: string }>,
  stylesheets: Array<{ url: string; content: string }>
): { report: DesignSystemReport; markdown: string; componentsMarkdown: string } {
  const cssTexts = stylesheets.map((s) => s.content);
  for (const p of pages) {
    const $ = cheerio.load(p.html);
    $('style').each((_i, el) => {
      cssTexts.push($(el).text());
    });
  }

  const hexColors = uniqueMatches(cssTexts, /#[0-9a-fA-F]{3,8}\b/g, 25);
  const fontFamilies = uniqueMatches(cssTexts, /font-family\s*:\s*([^;}{]+)/gi, 10).map((s) =>
    s.replace(/^font-family\s*:\s*/i, '').trim()
  );
  const fontSizes = uniqueMatches(cssTexts, /font-size\s*:\s*([^;}{]+)/gi, 12).map((s) =>
    s.replace(/^font-size\s*:\s*/i, '').trim()
  );
  const fontWeights = uniqueMatches(cssTexts, /font-weight\s*:\s*([^;}{]+)/gi, 8).map((s) =>
    s.replace(/^font-weight\s*:\s*/i, '').trim()
  );
  const lineHeights = uniqueMatches(cssTexts, /line-height\s*:\s*([^;}{]+)/gi, 8).map((s) =>
    s.replace(/^line-height\s*:\s*/i, '').trim()
  );
  const breakpoints = uniqueMatches(cssTexts, /@(?:media[^{]+)\((?:min|max)-width\s*:\s*[^)]+\)/gi, 10);
  const borderRadii = uniqueMatches(cssTexts, /border-radius\s*:\s*([^;}{]+)/gi, 10).map((s) =>
    s.replace(/^border-radius\s*:\s*/i, '').trim()
  );
  const shadows = uniqueMatches(cssTexts, /box-shadow\s*:\s*([^;}{]+)/gi, 8).map((s) =>
    s.replace(/^box-shadow\s*:\s*/i, '').trim()
  );

  let hasNavbar = false;
  let hasHeader = false;
  let hasFooter = false;
  let hasSidebar = false;
  let buttonCount = 0;
  let formCount = 0;
  let tableCount = 0;
  let modalMarkers = 0;

  for (const p of pages) {
    const $ = cheerio.load(p.html);
    if ($('nav').length > 0) hasNavbar = true;
    if ($('header').length > 0) hasHeader = true;
    if ($('footer').length > 0) hasFooter = true;
    if ($('aside, [class*="sidebar"]').length > 0) hasSidebar = true;
    buttonCount += $('button, [role="button"], input[type="submit"]').length;
    formCount += $('form').length;
    tableCount += $('table').length;
    modalMarkers += $('[role="dialog"], dialog, [class*="modal"]').length;
  }

  const report: DesignSystemReport = {
    captureId,
    generatedAt: new Date().toISOString(),
    colors: {
      primary: hexColors.slice(0, 3),
      background: hexColors.slice(0, 2),
      text: hexColors.slice(2, 4),
      allObserved: hexColors
    },
    typography: {
      fontFamilies,
      fontSizes,
      fontWeights,
      lineHeights
    },
    layout: {
      breakpoints,
      borderRadii,
      shadows
    },
    components: {
      hasNavbar,
      hasHeader,
      hasFooter,
      hasSidebar,
      buttonCount,
      formCount,
      tableCount,
      modalMarkers
    }
  };

  const markdown = `# Design System Report

- **Capture ID:** \`${captureId}\`
- **Observed Colors:** ${hexColors.length > 0 ? hexColors.map((c) => `\`${c}\``).join(', ') : 'None extracted from CSS'}
- **Font Families:** ${fontFamilies.length > 0 ? fontFamilies.join(' | ') : 'Browser default'}
- **Breakpoints:** ${breakpoints.length > 0 ? breakpoints.join(', ') : 'None observed'}
- **Border Radii:** ${borderRadii.length > 0 ? borderRadii.join(', ') : 'None observed'}
`;

  const componentsMarkdown = `# Components Analysis

- **Navbar (\`<nav>\`):** ${hasNavbar ? 'Detected' : 'Not detected'}
- **Header (\`<header>\`):** ${hasHeader ? 'Detected' : 'Not detected'}
- **Footer (\`<footer>\`):** ${hasFooter ? 'Detected' : 'Not detected'}
- **Sidebar:** ${hasSidebar ? 'Detected' : 'Not detected'}
- **Buttons:** ${buttonCount}
- **Forms:** ${formCount}
- **Tables:** ${tableCount}
- **Dialog / Modal markers:** ${modalMarkers}
`;

  return { report, markdown, componentsMarkdown };
}
