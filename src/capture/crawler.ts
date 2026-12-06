import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { neutralizeSensitiveForms } from '../security/ownership.js';
import { resolveSafeWorkspacePath, safeFetchWithSsrf, type SsrfOptions } from '../security/ssrf.js';
import type {
  CaptureManifest,
  CapturedAsset,
  CapturedPage,
  MissingResource
} from '../types/capture.js';
import {
  detectAntiBotChallenge,
  isPathAllowedByRobots,
  parseRetryAfterMs,
  parseRobotsTxt,
  type RobotsRules
} from './robots.js';

export interface CrawlConfig {
  captureId: string;
  rootUrl: string;
  workspaceDir: string;
  maxPages: number;
  maxDepth: number;
  scope?: {
    includePaths?: string[];
    excludePaths?: string[];
  };
  neutralizeForms?: boolean;
  skipOfflineWrite?: boolean;
  ssrfOptions?: SsrfOptions;
  onProgress?: (event: { phase: string; message: string; pagesCaptured: number; assetsCaptured: number }) => void;
}

export interface CrawlOutput {
  manifest: CaptureManifest;
  robotsRules: RobotsRules;
  neutralizedFormsCount: number;
  pageContents: Map<string, string>;
  scriptContents: Map<string, string>;
  stylesheetContents: Map<string, string>;
}

const TRACKING_PARAMS = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid']);

export function canonicalizeUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.hash = '';
  const keys = [...url.searchParams.keys()];
  for (const key of keys) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.toString();
}

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'index';
}

function urlToRelativeHtmlPath(pageUrl: string): string {
  const u = new URL(pageUrl);
  let p = u.pathname;
  if (p === '/' || p === '') return 'pages/index.html';
  p = p.replace(/^\/+|\/+$/g, '');
  const segments = p.split('/').map(sanitizeSegment);
  if (segments[segments.length - 1]?.includes('.html')) {
    return path.posix.join('pages', ...segments);
  }
  return path.posix.join('pages', ...segments, 'index.html');
}

function classifyAsset(urlStr: string, mimeType: string): CapturedAsset['resourceType'] {
  const lowerUrl = urlStr.toLowerCase().split('?')[0] ?? '';
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.includes('text/css') || lowerUrl.endsWith('.css')) return 'css';
  if (lowerMime.includes('javascript') || lowerUrl.endsWith('.js') || lowerUrl.endsWith('.mjs')) return 'javascript';
  if (lowerUrl.endsWith('.ts') || lowerUrl.endsWith('.tsx')) return 'typescript';
  if (lowerUrl.endsWith('.ico') || lowerUrl.includes('favicon')) return 'icon';
  if (
    lowerMime.startsWith('image/') ||
    /\.(png|jpe?g|webp|avif|gif|svg)$/.test(lowerUrl)
  ) {
    return 'image';
  }
  if (lowerMime.includes('font') || /\.(woff2?|ttf|otf|eot)$/.test(lowerUrl)) return 'font';
  if (lowerMime.startsWith('video/') || lowerMime.startsWith('audio/') || /\.(mp4|webm|mp3|wav)$/.test(lowerUrl)) {
    return 'media';
  }
  if (lowerMime.includes('pdf') || lowerUrl.endsWith('.pdf')) return 'document';
  if (lowerMime.includes('json') || lowerMime.includes('xml') || /\.(json|xml)$/.test(lowerUrl)) return 'data';
  return 'other';
}

function assetFolder(resourceType: CapturedAsset['resourceType']): string {
  switch (resourceType) {
    case 'css':
      return 'css';
    case 'javascript':
      return 'javascript';
    case 'typescript':
      return 'typescript';
    case 'image':
      return 'images';
    case 'icon':
      return 'icons';
    case 'font':
      return 'fonts';
    case 'media':
      return 'media';
    case 'document':
      return 'documents';
    case 'data':
      return 'data';
    default:
      return 'assets';
  }
}

function assetLocalPath(urlStr: string, resourceType: CapturedAsset['resourceType'], hash: string): string {
  const u = new URL(urlStr);
  const base = path.posix.basename(u.pathname) || 'resource';
  const safeBase = sanitizeSegment(base);
  const folder = assetFolder(resourceType);
  return path.posix.join(folder, `${hash.slice(0, 8)}-${safeBase}`);
}

function writeWorkspaceFile(workspaceDir: string, relPath: string, content: Buffer | string): void {
  const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content);
}

export async function runStaticCrawl(config: CrawlConfig): Promise<CrawlOutput> {
  const startCanonical = canonicalizeUrl(config.rootUrl);
  const rootOrigin = new URL(startCanonical).origin;

  const queue: Array<{ url: string; depth: number }> = [{ url: startCanonical, depth: 0 }];
  const visitedPages = new Set<string>();
  const queryVariantCounts = new Map<string, number>();
  const maxQueryVariantsPerPath = 5;
  const downloadedAssets = new Map<string, CapturedAsset>();
  const missingResources: MissingResource[] = [];
  const pages: CapturedPage[] = [];
  const pageContents = new Map<string, string>();
  const scriptContents = new Map<string, string>();
  const stylesheetContents = new Map<string, string>();
  const dependencyEdges: Array<{ from: string; to: string; type: string }> = [];
  let neutralizedFormsCount = 0;

  // Fetch and parse robots.txt (RFC 9309)
  let robotsRules: RobotsRules = {
    disallow: [],
    allow: [],
    crawlDelayMs: 0,
    sitemaps: [],
    contentSignals: { raw: [], unrecognizedDirectives: [] }
  };
  try {
    const robotsUrl = `${rootOrigin}/robots.txt`;
    const rRes = await safeFetchWithSsrf(robotsUrl, config.ssrfOptions);
    if (rRes.response.ok) {
      robotsRules = parseRobotsTxt(rRes.bodyBuffer.toString('utf8'));
    }
  } catch {
    // robots.txt optional if unreachable
  }

  // Try sitemap.xml discovery (non-fatal if missing)
  try {
    const sitemapUrl = `${rootOrigin}/sitemap.xml`;
    const { response, bodyBuffer } = await safeFetchWithSsrf(sitemapUrl, config.ssrfOptions);
    if (response.ok) {
      const xml = bodyBuffer.toString('utf8');
      const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gi)].map((m) => m[1]!.trim());
      for (const loc of locs.slice(0, config.maxPages)) {
        try {
          const cand = canonicalizeUrl(loc);
          if (new URL(cand).origin === rootOrigin && !visitedPages.has(cand)) {
            queue.push({ url: cand, depth: 1 });
          }
        } catch {
          // ignore malformed sitemap URLs
        }
      }
    }
  } catch {
    // sitemap is optional
  }

  while (queue.length > 0 && pages.length < config.maxPages) {
    const current = queue.shift()!;
    if (visitedPages.has(current.url) || current.depth > config.maxDepth) continue;

    const currentPathname = new URL(current.url).pathname;
    if (config.scope?.excludePaths?.some((p) => currentPathname.startsWith(p))) {
      missingResources.push({
        url: current.url,
        referringPage: current.url,
        resourceType: 'html',
        reason: 'Excluded by scope.excludePaths'
      });
      continue;
    }
    if (
      config.scope?.includePaths &&
      config.scope.includePaths.length > 0 &&
      current.depth > 0 &&
      !config.scope.includePaths.some((p) => currentPathname.startsWith(p))
    ) {
      continue;
    }
    if (!isPathAllowedByRobots(currentPathname, robotsRules)) {
      missingResources.push({
        url: current.url,
        referringPage: current.url,
        resourceType: 'html',
        reason: 'Disallowed by robots.txt (RFC 9309)'
      });
      continue;
    }

    if (robotsRules.crawlDelayMs > 0 && pages.length > 0) {
      await new Promise((r) => setTimeout(r, robotsRules.crawlDelayMs));
    }

    visitedPages.add(current.url);

    try {
      let fetched = await safeFetchWithSsrf(current.url, config.ssrfOptions);
      // Honor 429 / 503 with bounded exponential backoff (numeric or HTTP-date Retry-After)
      for (let attempt = 0; attempt < 2 && (fetched.response.status === 429 || fetched.response.status === 503); attempt++) {
        const headerMs = parseRetryAfterMs(fetched.response.headers.get('retry-after'));
        const waitMs = Math.min(Math.max(headerMs, 300 * (attempt + 1)), 3000);
        await new Promise((r) => setTimeout(r, waitMs));
        fetched = await safeFetchWithSsrf(current.url, config.ssrfOptions);
      }

      const { response, finalUrl, bodyBuffer } = fetched;
      const contentType = response.headers.get('content-type') ?? 'text/html';

      const rawText = bodyBuffer.toString('utf8');
      const challengeReason = detectAntiBotChallenge(response.status, rawText);
      if (challengeReason) {
        missingResources.push({
          url: current.url,
          referringPage: current.url,
          resourceType: 'html',
          statusCode: response.status,
          reason: `${challengeReason} — stopped without bypassing`
        });
        break;
      }

      if (!response.ok) {
        missingResources.push({
          url: current.url,
          referringPage: current.url,
          resourceType: 'html',
          statusCode: response.status,
          reason: `HTTP ${response.status}`
        });
        continue;
      }

      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        continue;
      }

      const html = bodyBuffer.toString('utf8');
      const $ = cheerio.load(html);
      const title = $('title').first().text().trim() || finalUrl;
      const hash = sha256(bodyBuffer);
      const localRel = urlToRelativeHtmlPath(finalUrl);
      const originalRel = path.posix.join('original', localRel);
      const offlineRel = path.posix.join('offline', localRel);

      writeWorkspaceFile(config.workspaceDir, originalRel, bodyBuffer);
      pageContents.set(finalUrl, html);

      const discoveredLinks: string[] = [];
      $('a[href]').each((_idx, el) => {
        const rawHref = $(el).attr('href');
        if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
          return;
        }
        try {
          const resolved = new URL(rawHref, finalUrl);
          if (resolved.origin === rootOrigin && (resolved.protocol === 'http:' || resolved.protocol === 'https:')) {
            const canon = canonicalizeUrl(resolved.toString());
            discoveredLinks.push(canon);
            const variantKey = `${resolved.origin}${resolved.pathname}`;
            const variantCount = queryVariantCounts.get(variantKey) ?? 0;
            const hasQuery = resolved.search.length > 1;
            if (
              !visitedPages.has(canon) &&
              current.depth + 1 <= config.maxDepth &&
              (!hasQuery || variantCount < maxQueryVariantsPerPath)
            ) {
              if (hasQuery) queryVariantCounts.set(variantKey, variantCount + 1);
              queue.push({ url: canon, depth: current.depth + 1 });
            }
          }
        } catch {
          // ignore invalid href
        }
      });

      const assetUrls = new Set<string>();
      const collectAttr = (selector: string, attr: string) => {
        $(selector).each((_idx, el) => {
          const val = $(el).attr(attr);
          if (!val || val.startsWith('data:') || val.startsWith('blob:')) return;
          try {
            const abs = new URL(val, finalUrl).toString();
            if (abs.startsWith('http://') || abs.startsWith('https://')) {
              assetUrls.add(abs);
            }
          } catch {
            // ignore
          }
        });
      };

      collectAttr('link[rel="stylesheet"]', 'href');
      collectAttr('link[rel*="icon"]', 'href');
      collectAttr('link[rel="preload"], link[rel="modulepreload"], link[rel="prefetch"]', 'href');
      collectAttr('script[src]', 'src');
      collectAttr('img[src]', 'src');
      collectAttr('source[src]', 'src');
      collectAttr('video[src]', 'src');
      collectAttr('video[poster]', 'poster');
      collectAttr('audio[src]', 'src');
      collectAttr('track[src]', 'src');
      collectAttr('iframe[src]', 'src');

      $('img[srcset], source[srcset]').each((_idx, el) => {
        const srcset = $(el).attr('srcset');
        if (!srcset) return;
        for (const candidate of srcset.split(',')) {
          const rawUrl = candidate.trim().split(/\s+/)[0];
          if (!rawUrl || rawUrl.startsWith('data:') || rawUrl.startsWith('blob:')) continue;
          try {
            const abs = new URL(rawUrl, finalUrl).toString();
            if (abs.startsWith('http://') || abs.startsWith('https://')) {
              assetUrls.add(abs);
            }
          } catch {
            // ignore
          }
        }
      });

      const offlinePathMap = new Map<string, string>();
      const downloadedCssQueue: Array<{ url: string; relAsset: string; cssText: string }> = [];
      const assetQueue = [...assetUrls];

      while (assetQueue.length > 0) {
        const assetUrl = assetQueue.shift()!;
        dependencyEdges.push({ from: finalUrl, to: assetUrl, type: 'page_asset' });
        const existing = downloadedAssets.get(assetUrl);
        if (existing) {
          offlinePathMap.set(assetUrl, existing.localPath);
          continue;
        }
        try {
          const assetRes = await safeFetchWithSsrf(assetUrl, config.ssrfOptions);
          if (!assetRes.response.ok) {
            missingResources.push({
              url: assetUrl,
              referringPage: finalUrl,
              resourceType: classifyAsset(assetUrl, ''),
              statusCode: assetRes.response.status,
              reason: `HTTP ${assetRes.response.status}`
            });
            continue;
          }
          const mime = assetRes.response.headers.get('content-type') ?? 'application/octet-stream';
          const resType = classifyAsset(assetRes.finalUrl, mime);
          const aHash = sha256(assetRes.bodyBuffer);
          const relAsset = assetLocalPath(assetRes.finalUrl, resType, aHash);
          writeWorkspaceFile(config.workspaceDir, path.posix.join('original', relAsset), assetRes.bodyBuffer);
          if (!config.skipOfflineWrite) {
            writeWorkspaceFile(config.workspaceDir, path.posix.join('offline', relAsset), assetRes.bodyBuffer);
          }

          if (resType === 'javascript') {
            scriptContents.set(assetUrl, assetRes.bodyBuffer.toString('utf8'));
          } else if (resType === 'css') {
            const cssText = assetRes.bodyBuffer.toString('utf8');
            stylesheetContents.set(assetUrl, cssText);
            downloadedCssQueue.push({ url: assetRes.finalUrl, relAsset, cssText });
            // Extract CSS url(...) and @import dependencies
            const cssRefs = [
              ...cssText.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi),
              ...cssText.matchAll(/@import\s+['"]([^'"]+)['"]/gi)
            ];
            for (const m of cssRefs) {
              const ref = m[1];
              if (!ref || ref.startsWith('data:') || ref.startsWith('blob:')) continue;
              try {
                const absCssDep = new URL(ref, assetRes.finalUrl).toString();
                if ((absCssDep.startsWith('http://') || absCssDep.startsWith('https://')) && !downloadedAssets.has(absCssDep)) {
                  dependencyEdges.push({ from: assetUrl, to: absCssDep, type: 'css_dependency' });
                  assetQueue.push(absCssDep);
                }
              } catch {
                // ignore
              }
            }
          }

          const assetRecord: CapturedAsset = {
            url: assetUrl,
            localPath: relAsset,
            mimeType: mime,
            resourceType: resType,
            sizeBytes: assetRes.bodyBuffer.byteLength,
            sha256: aHash,
            statusCode: assetRes.response.status,
            referringPage: finalUrl,
            captureMethod: 'static',
            originStatus: 'original',
            capturedAt: new Date().toISOString()
          };
          downloadedAssets.set(assetUrl, assetRecord);
          offlinePathMap.set(assetUrl, relAsset);
        } catch (err) {
          missingResources.push({
            url: assetUrl,
            referringPage: finalUrl,
            resourceType: classifyAsset(assetUrl, ''),
            reason: err instanceof Error ? err.message : 'Fetch error'
          });
        }
      }

      // Rewrite CSS url(...) and @import in offline/css/*.css to point to captured offline assets
      if (!config.skipOfflineWrite) {
        for (const cssItem of downloadedCssQueue) {
          const cssDirPosix = path.posix.dirname(cssItem.relAsset);
          let rewrittenCss = cssItem.cssText.replace(
            /url\(\s*(['"]?)([^'")\s]+)\1\s*\)/gi,
            (full, quote: string, ref: string) => {
              if (!ref || ref.startsWith('data:') || ref.startsWith('blob:')) return full;
              try {
                const abs = new URL(ref, cssItem.url).toString();
                const mapped = offlinePathMap.get(abs);
                if (mapped) {
                  return `url(${quote}${path.posix.relative(cssDirPosix, mapped)}${quote})`;
                }
              } catch {
                // ignore
              }
              return full;
            }
          );
          rewrittenCss = rewrittenCss.replace(
            /@import\s+(['"])([^'"]+)\1/gi,
            (full, quote: string, ref: string) => {
              try {
                const abs = new URL(ref, cssItem.url).toString();
                const mapped = offlinePathMap.get(abs);
                if (mapped) {
                  return `@import ${quote}${path.posix.relative(cssDirPosix, mapped)}${quote}`;
                }
              } catch {
                // ignore
              }
              return full;
            }
          );
          writeWorkspaceFile(config.workspaceDir, path.posix.join('offline', cssItem.relAsset), rewrittenCss);
        }
      }

      // Rewrite offline HTML asset references and internal page links relative to offline/pages/...
      const $offline = cheerio.load(html);
      const pageDirPosix = path.posix.dirname(localRel);
      const rewriteAttr = (selector: string, attr: string) => {
        $offline(selector).each((_idx, el) => {
          const val = $offline(el).attr(attr);
          if (!val) return;
          try {
            const abs = new URL(val, finalUrl).toString();
            const mapped = offlinePathMap.get(abs);
            if (mapped) {
              $offline(el).attr(attr, path.posix.relative(pageDirPosix, mapped));
            }
          } catch {
            // ignore
          }
        });
      };
      rewriteAttr('link[rel="stylesheet"]', 'href');
      rewriteAttr('link[rel*="icon"]', 'href');
      rewriteAttr('link[rel="preload"], link[rel="modulepreload"], link[rel="prefetch"]', 'href');
      rewriteAttr('script[src]', 'src');
      rewriteAttr('img[src]', 'src');
      rewriteAttr('video[src], video[poster], audio[src], track[src], source[src]', 'src');
      rewriteAttr('video[poster]', 'poster');

      // Rewrite internal <a> links to local offline HTML paths
      $offline('a[href]').each((_idx, el) => {
        const rawHref = $offline(el).attr('href');
        if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) return;
        try {
          const resolved = new URL(rawHref, finalUrl);
          if (resolved.origin === rootOrigin && (resolved.protocol === 'http:' || resolved.protocol === 'https:')) {
            const targetRel = urlToRelativeHtmlPath(canonicalizeUrl(resolved.toString()));
            $offline(el).attr('href', path.posix.relative(pageDirPosix, targetRel));
          }
        } catch {
          // ignore
        }
      });

      if (!config.skipOfflineWrite) {
        let offlineHtml = $offline.html();
        if (config.neutralizeForms !== false) {
          const neutralized = neutralizeSensitiveForms(offlineHtml);
          offlineHtml = neutralized.html;
          neutralizedFormsCount += neutralized.neutralizedCount;
        }
        writeWorkspaceFile(config.workspaceDir, offlineRel, offlineHtml);
      }

      const headersObj: Record<string, string> = {};
      response.headers.forEach((v, k) => {
        headersObj[k.toLowerCase()] = v;
      });

      pages.push({
        url: current.url,
        canonicalUrl: finalUrl,
        localPath: originalRel,
        offlinePath: offlineRel,
        statusCode: response.status,
        contentType,
        title,
        sizeBytes: bodyBuffer.byteLength,
        sha256: hash,
        depth: current.depth,
        capturedAt: new Date().toISOString(),
        captureMethod: 'static',
        headers: headersObj,
        links: [...new Set(discoveredLinks)],
        assetUrls: [...assetUrls]
      });

      config.onProgress?.({
        phase: 'crawling',
        message: `Captured ${finalUrl}`,
        pagesCaptured: pages.length,
        assetsCaptured: downloadedAssets.size
      });
    } catch (err) {
      missingResources.push({
        url: current.url,
        referringPage: current.url,
        resourceType: 'html',
        reason: err instanceof Error ? err.message : 'Crawl error'
      });
    }
  }

  const manifest: CaptureManifest = {
    captureId: config.captureId,
    rootUrl: config.rootUrl,
    createdAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    pages,
    assets: [...downloadedAssets.values()],
    missingResources
  };

  writeWorkspaceFile(config.workspaceDir, 'manifest.json', JSON.stringify(manifest, null, 2));
  writeWorkspaceFile(
    config.workspaceDir,
    'reports/missing-resources.json',
    JSON.stringify(missingResources, null, 2)
  );
  writeWorkspaceFile(
    config.workspaceDir,
    'reports/page-inventory.json',
    JSON.stringify(
      pages.map((p) => ({ url: p.canonicalUrl, title: p.title, statusCode: p.statusCode, depth: p.depth })),
      null,
      2
    )
  );
  writeWorkspaceFile(
    config.workspaceDir,
    'reports/dependency-graph.json',
    JSON.stringify(
      {
        nodes: [
          ...pages.map((p) => ({ id: p.canonicalUrl, kind: 'page' })),
          ...[...downloadedAssets.values()].map((a) => ({ id: a.url, kind: a.resourceType }))
        ],
        edges: dependencyEdges
      },
      null,
      2
    )
  );

  return {
    manifest,
    robotsRules,
    neutralizedFormsCount,
    pageContents,
    scriptContents,
    stylesheetContents
  };
}
