import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  FIXED_CRAWLER_USER_AGENT,
  resolveSafeWorkspacePath,
  safeFetchWithSsrf,
  validateUrlSecurity,
  type SsrfOptions
} from '../security/ssrf.js';
import type { NetworkObservation, ScreenshotRecord } from '../types/capture.js';
import {
  CONSENT_BANNER_SELECTORS,
  isActionAllowedBySafetyDenylist,
  SAFE_EXPAND_SELECTORS,
  type BehaviorLogEntry
} from './behaviors.js';

export const STANDARD_VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
  { name: 'small-mobile', width: 360, height: 800 }
] as const;

export interface BrowserCaptureResult {
  available: boolean;
  reason?: string;
  pagesVisited: string[];
  finalDomHtmlByUrl: Record<string, string>;
  networkObservations: NetworkObservation[];
  screenshots: ScreenshotRecord[];
  consoleErrors: string[];
  behaviors: BehaviorLogEntry[];
  bannersDismissed: string[];
}

export async function runBrowserCapture(
  urls: string | string[],
  workspaceDir: string,
  ssrfOptions: SsrfOptions = {},
  options: { maxScrollMs?: number; dismissConsentBanners?: boolean } = {}
): Promise<BrowserCaptureResult> {
  const targetUrls = Array.isArray(urls) ? urls : [urls];
  for (const u of targetUrls) {
    await validateUrlSecurity(u, ssrfOptions);
  }

  let playwright: typeof import('playwright') | null = null;
  try {
    playwright = await import('playwright');
  } catch {
    return {
      available: false,
      reason: 'Playwright package is not installed; falling back to static capture.',
      pagesVisited: [],
      finalDomHtmlByUrl: {},
      networkObservations: [],
      screenshots: [],
      consoleErrors: [],
      behaviors: [],
      bannersDismissed: []
    };
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch (err) {
    return {
      available: false,
      reason: `Chromium browser binary unavailable (${err instanceof Error ? err.message : 'launch failed'}).`,
      pagesVisited: [],
      finalDomHtmlByUrl: {},
      networkObservations: [],
      screenshots: [],
      consoleErrors: [],
      behaviors: [],
      bannersDismissed: []
    };
  }

  const networkObservations: NetworkObservation[] = [];
  const screenshots: ScreenshotRecord[] = [];
  const consoleErrors: string[] = [];
  const pagesVisited: string[] = [];
  const finalDomHtmlByUrl: Record<string, string> = {};
  const behaviors: BehaviorLogEntry[] = [];
  const bannersDismissed: string[] = [];
  const maxBodyBytes = ssrfOptions.maxBytes ?? 10 * 1024 * 1024;
  const maxScrollMs = options.maxScrollMs ?? 2500;

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent: FIXED_CRAWLER_USER_AGENT
    });

    await context.route('**/*', async (route) => {
      const req = route.request();
      const reqUrl = req.url();
      if (!reqUrl.startsWith('http://') && !reqUrl.startsWith('https://')) {
        await route.abort('blockedbyclient');
        return;
      }
      if (req.method().toUpperCase() !== 'GET') {
        await route.abort('blockedbyclient');
        return;
      }
      try {
        const fetched = await safeFetchWithSsrf(reqUrl, ssrfOptions);
        if (req.isNavigationRequest() && fetched.finalUrl !== reqUrl) {
          await route.fulfill({
            status: 302,
            headers: { location: fetched.finalUrl }
          });
          return;
        }
        const headersObj: Record<string, string> = {};
        fetched.response.headers.forEach((v, k) => {
          headersObj[k] = v;
        });
        await route.fulfill({
          status: fetched.response.status,
          headers: headersObj,
          body: fetched.bodyBuffer
        });
      } catch {
        await route.abort('blockedbyclient');
      }
    });

    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    page.on('response', async (res) => {
      const req = res.request();
      const resourceType = req.resourceType();
      if (resourceType === 'xhr' || resourceType === 'fetch') {
        let bodySample: string | undefined;
        let bodySizeBytes: number | undefined;
        let bodySha256: string | undefined;
        let bodyLocalPath: string | undefined;
        let bodySkippedReason: string | undefined;

        try {
          const buf = await res.body();
          bodySizeBytes = buf.byteLength;
          if (buf.byteLength > maxBodyBytes) {
            bodySkippedReason = `Response body (${buf.byteLength} bytes) exceeded cap (${maxBodyBytes} bytes)`;
          } else {
            bodySha256 = crypto.createHash('sha256').update(buf).digest('hex');
            const relNet = path.posix.join('original', 'network', `${bodySha256.slice(0, 12)}.bin`);
            const fullNet = resolveSafeWorkspacePath(workspaceDir, relNet);
            fs.mkdirSync(path.dirname(fullNet), { recursive: true });
            fs.writeFileSync(fullNet, buf);
            bodyLocalPath = relNet;
            bodySample = buf.toString('utf8').slice(0, 2000);
          }
        } catch (err) {
          bodySkippedReason = err instanceof Error ? err.message : 'Unable to read response body';
        }

        networkObservations.push({
          url: res.url(),
          method: req.method(),
          statusCode: res.status(),
          mimeType: res.headers()['content-type'] ?? 'application/octet-stream',
          requestHeaders: req.headers(),
          responseHeaders: res.headers(),
          ...(bodySample !== undefined ? { responseBodySample: bodySample } : {}),
          ...(bodySizeBytes !== undefined ? { responseBodySizeBytes: bodySizeBytes } : {}),
          ...(bodySha256 !== undefined ? { responseBodySha256: bodySha256 } : {}),
          ...(bodyLocalPath !== undefined ? { responseBodyLocalPath: bodyLocalPath } : {}),
          ...(bodySkippedReason !== undefined ? { responseBodySkippedReason: bodySkippedReason } : {}),
          initiator: resourceType,
          timestamp: new Date().toISOString()
        });
      }
    });

    for (let idx = 0; idx < targetUrls.length; idx++) {
      const url = targetUrls[idx]!;
      await page.goto(url, { waitUntil: 'networkidle', timeout: ssrfOptions.timeoutMs ?? 15000 });
      pagesVisited.push(url);

      // Safe autoscroll bounded by maxScrollMs
      const scrollStart = Date.now();
      await page.evaluate(async (limitMs: number) => {
        const start = Date.now();
        while (Date.now() - start < limitMs && window.scrollY + window.innerHeight < document.body.scrollHeight) {
          window.scrollBy(0, 600);
          await new Promise((r) => setTimeout(r, 100));
        }
        window.scrollTo(0, 0);
      }, maxScrollMs);
      behaviors.push({
        behavior: 'autoscroll',
        status: 'completed',
        details: `Scrolled ${url}`,
        durationMs: Date.now() - scrollStart
      });

      // Consent banner dismissal
      if (options.dismissConsentBanners !== false) {
        const bStart = Date.now();
        let dismissed = false;
        for (const sel of CONSENT_BANNER_SELECTORS) {
          const loc = page.locator(sel).first();
          if ((await loc.count()) > 0 && isActionAllowedBySafetyDenylist(sel)) {
            await loc.click({ timeout: 1000 }).catch(() => undefined);
            bannersDismissed.push(sel);
            dismissed = true;
            break;
          }
        }
        behaviors.push({
          behavior: 'consent_banner',
          status: dismissed ? 'completed' : 'skipped',
          details: dismissed ? `Dismissed consent banner on ${url}` : `No consent banner matched on ${url}`,
          durationMs: Date.now() - bStart
        });
      }

      // Safe expand (non-destructive)
      const expStart = Date.now();
      for (const sel of SAFE_EXPAND_SELECTORS) {
        const loc = page.locator(sel).first();
        if ((await loc.count()) > 0) {
          const text = (await loc.innerText().catch(() => '')) || sel;
          if (!isActionAllowedBySafetyDenylist(text)) {
            behaviors.push({
              behavior: 'safe_expand',
              status: 'blocked_denylist',
              details: `Blocked destructive element "${text}"`,
              durationMs: Date.now() - expStart
            });
            continue;
          }
          await loc.click({ timeout: 800 }).catch(() => undefined);
        }
      }

      finalDomHtmlByUrl[url] = await page.content();

      for (const vp of STANDARD_VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const relPath = path.posix.join('screenshots', vp.name, `page-${idx}.png`);
        const fullPath = resolveSafeWorkspacePath(workspaceDir, relPath);
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        await page.screenshot({ path: fullPath, fullPage: true });
        screenshots.push({
          viewport: vp.name,
          width: vp.width,
          height: vp.height,
          pageUrl: url,
          filePath: relPath
        });
      }
    }

    return {
      available: true,
      pagesVisited,
      finalDomHtmlByUrl,
      networkObservations,
      screenshots,
      consoleErrors,
      behaviors,
      bannersDismissed
    };
  } finally {
    await browser.close();
  }
}
