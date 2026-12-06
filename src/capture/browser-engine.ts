import fs from 'node:fs';
import path from 'node:path';
import { resolveSafeWorkspacePath, validateUrlSecurity, type SsrfOptions } from '../security/ssrf.js';
import type { NetworkObservation, ScreenshotRecord } from '../types/capture.js';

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
  finalDomHtml?: string;
  networkObservations: NetworkObservation[];
  screenshots: ScreenshotRecord[];
  consoleErrors: string[];
}

export async function runBrowserCapture(
  url: string,
  workspaceDir: string,
  ssrfOptions: SsrfOptions = {}
): Promise<BrowserCaptureResult> {
  await validateUrlSecurity(url, ssrfOptions);

  let playwright: typeof import('playwright') | null = null;
  try {
    playwright = await import('playwright');
  } catch {
    return {
      available: false,
      reason: 'Playwright package is not installed; falling back to static capture.',
      networkObservations: [],
      screenshots: [],
      consoleErrors: []
    };
  }

  let browser;
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch (err) {
    return {
      available: false,
      reason: `Chromium browser binary unavailable (${err instanceof Error ? err.message : 'launch failed'}).`,
      networkObservations: [],
      screenshots: [],
      consoleErrors: []
    };
  }

  const networkObservations: NetworkObservation[] = [];
  const screenshots: ScreenshotRecord[] = [];
  const consoleErrors: string[] = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (!reqUrl.startsWith('http://') && !reqUrl.startsWith('https://')) {
        await route.abort('blockedbyclient');
        return;
      }
      try {
        await validateUrlSecurity(reqUrl, ssrfOptions);
        await route.continue();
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
        try {
          const text = await res.text();
          bodySample = text.slice(0, 2000);
        } catch {
          bodySample = undefined;
        }
        networkObservations.push({
          url: res.url(),
          method: req.method(),
          statusCode: res.status(),
          mimeType: res.headers()['content-type'] ?? 'application/octet-stream',
          requestHeaders: req.headers(),
          responseHeaders: res.headers(),
          ...(bodySample !== undefined ? { responseBodySample: bodySample } : {}),
          initiator: resourceType,
          timestamp: new Date().toISOString()
        });
      }
    });

    await page.goto(url, { waitUntil: 'networkidle', timeout: ssrfOptions.timeoutMs ?? 15000 });
    const finalDomHtml = await page.content();

    for (const vp of STANDARD_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const relPath = path.posix.join('screenshots', vp.name, 'home.png');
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

    return {
      available: true,
      finalDomHtml,
      networkObservations,
      screenshots,
      consoleErrors
    };
  } finally {
    await browser.close();
  }
}
