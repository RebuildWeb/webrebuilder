import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import * as cheerio from 'cheerio';
import type { FidelityLevel } from '../types/capture.js';

export interface FidelityReport {
  fidelityLevelRequested: FidelityLevel;
  structuralSimilarity: number;
  domTextSimilarity: number;
  assetPresenceRatio: number;
  notMeasured: string[];
  notes: string[];
}

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2'
};

export async function startOfflineReplayServer(
  offlineDir: string,
  options: { disableJsReplay?: boolean } = {}
): Promise<{ url: string; close: () => Promise<void> }> {
  const root = fs.realpathSync(path.resolve(offlineDir));
  const disableJs = options.disableJsReplay !== false;
  const cspHeader = disableJs
    ? "default-src 'self'; script-src 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'"
    : "default-src 'self'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'";

  const isInsideRoot = (targetPath: string): boolean => {
    try {
      const realTarget = fs.realpathSync(targetPath);
      const rel = path.relative(root, realTarget);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    } catch {
      return false;
    }
  };

  const server = http.createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0] ?? '/';
    if (reqPath.includes('\0') || reqPath.includes('..')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const safeRel = reqPath === '/' ? 'pages/index.html' : reqPath.replace(/^\/+/, '');
    let candidate = path.resolve(root, safeRel);
    const initialRel = path.relative(root, candidate);
    if (initialRel.startsWith('..') || path.isAbsolute(initialRel)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      candidate = path.join(candidate, 'index.html');
    }
    if (!fs.existsSync(candidate)) {
      const pageCandidate = path.resolve(root, 'pages', safeRel, 'index.html');
      const pRel = path.relative(root, pageCandidate);
      if (!pRel.startsWith('..') && !path.isAbsolute(pRel) && fs.existsSync(pageCandidate)) {
        candidate = pageCandidate;
      } else {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
    }
    if (!isInsideRoot(candidate)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const ext = path.extname(candidate).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_MAP[ext] ?? 'application/octet-stream',
      'Content-Security-Policy': cspHeader,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    fs.createReadStream(candidate).pipe(res);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

function extractDomMetrics(html: string) {
  const $ = cheerio.load(html);
  const headings = $('h1, h2, h3').length;
  const navLinks = $('nav a').length;
  const forms = $('form').length;
  const images = $('img').length;
  $('script, style, noscript').remove();
  const tokens = new Set(
    $('body')
      .text()
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
  return { headings, navLinks, forms, images, tokens };
}

export function measureDomFidelity(params: {
  fidelityLevel: FidelityLevel;
  originalHtml: string;
  targetHtml: string;
  assetsCaptured: number;
  assetsMissing: number;
}): FidelityReport {
  const orig = extractDomMetrics(params.originalHtml);
  const tgt = extractDomMetrics(params.targetHtml);

  const ratio = (a: number, b: number) => {
    const max = Math.max(a, b, 1);
    return 1 - Math.abs(a - b) / max;
  };

  const structuralSimilarity = Math.round(
    ((ratio(orig.headings, tgt.headings) +
      ratio(orig.navLinks, tgt.navLinks) +
      ratio(orig.forms, tgt.forms) +
      ratio(orig.images, tgt.images)) /
      4) *
      100
  );

  let intersection = 0;
  for (const t of orig.tokens) {
    if (tgt.tokens.has(t)) intersection++;
  }
  const union = new Set([...orig.tokens, ...tgt.tokens]).size;
  const domTextSimilarity = union === 0 ? 100 : Math.round((intersection / union) * 100);

  const totalAssets = params.assetsCaptured + params.assetsMissing;
  const assetPresenceRatio =
    totalAssets === 0 ? 100 : Math.round((params.assetsCaptured / totalAssets) * 100);

  return {
    fidelityLevelRequested: params.fidelityLevel,
    structuralSimilarity,
    domTextSimilarity,
    assetPresenceRatio,
    notMeasured: [
      'pixel_diff: planned (requires Playwright Chromium visual comparison)',
      'computed_style_parity: planned',
      'interaction_parity: planned'
    ],
    notes: [
      'Reconstruction fidelity is an approximation based on DOM structure and text token overlap; visual pixel diff is not yet measured.'
    ]
  };
}
