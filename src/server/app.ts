import crypto from 'node:crypto';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { CaptureOrchestrator, type CaptureJobState } from '../capture/orchestrator.js';
import { resolveSafeWorkspacePath, SecurityError } from '../security/ssrf.js';

const createCaptureSchema = z.object({
  url: z.string().url(),
  mode: z.enum(['analyze-only', 'archive', 'faithful-offline', 'editable-reconstruction']).optional(),
  maxPages: z.number().int().min(1).max(200).optional(),
  maxDepth: z.number().int().min(0).max(6).optional(),
  enableBrowser: z.boolean().optional(),
  reconstruct: z.boolean().optional(),
  targetStackOverride: z.string().optional(),
  fidelityLevel: z.enum(['structural', 'high-fidelity', 'pixel-perfect']).optional(),
  aiConsent: z.boolean().optional(),
  costLimits: z
    .object({
      maxBrowserMinutes: z.number().positive().optional(),
      maxStorageBytes: z.number().int().positive().optional(),
      maxLlmTokens: z.number().int().nonnegative().optional()
    })
    .optional(),
  scope: z
    .object({
      includePaths: z.array(z.string()).optional(),
      excludePaths: z.array(z.string()).optional()
    })
    .optional(),
  async: z.boolean().optional()
});

const issueVerificationSchema = z.object({
  domain: z.string().min(1),
  requesterId: z.string().min(1).optional()
});

const verifyOwnershipSchema = z.object({
  domain: z.string().min(1),
  requesterId: z.string().min(1).optional(),
  originUrl: z.string().url().optional()
});

export interface ServerConfig {
  orchestrator: CaptureOrchestrator;
  apiKey?: string;
  rateLimitRpm?: number;
}

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>WebRebuilder — RebuildWeb Dashboard</title>
  <style>
    :root { --bg:#0b1120; --card:#0f172a; --border:#1e293b; --text:#f8fafc; --muted:#94a3b8; --accent:#38bdf8; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }
    header { border-bottom:1px solid var(--border); padding:1rem 1.5rem; display:flex; justify-content:space-between; align-items:center; }
    main { max-width:1100px; margin:2rem auto; padding:0 1.25rem; }
    .panel { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:1.5rem; margin-bottom:1.5rem; }
    .row { display:flex; gap:0.75rem; flex-wrap:wrap; margin-top:0.75rem; }
    input, select, button { font:inherit; border-radius:8px; border:1px solid #334155; padding:0.65rem 0.9rem; background:#060a14; color:var(--text); }
    input[type="url"] { flex:1; min-width:260px; }
    button { background:var(--accent); color:#0b1120; font-weight:700; border:none; cursor:pointer; }
    button:disabled { opacity:0.6; cursor:not-allowed; }
    .tabs { display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:1rem; }
    .tab { background:#111827; color:var(--muted); border:1px solid var(--border); padding:0.45rem 0.85rem; border-radius:8px; cursor:pointer; }
    .tab.active { background:rgba(56,189,248,0.14); color:var(--accent); border-color:var(--accent); }
    pre { background:#060a14; border:1px solid var(--border); padding:1rem; border-radius:8px; overflow:auto; max-height:480px; font-size:0.85rem; }
  </style>
</head>
<body>
  <header>
    <strong>RebuildWeb &middot; WebRebuilder</strong>
    <a href="https://rebuildweb.github.io/docs/" style="color:#38bdf8;text-decoration:none">Documentation</a>
  </header>
  <main>
    <section class="panel">
      <h1 style="margin-top:0">Website Capture &amp; Native Reconstruction</h1>
      <form id="capture-form">
        <div class="row">
          <input id="url-input" type="url" required placeholder="https://example.com" />
          <select id="capture-mode" title="Capture Mode">
            <option value="analyze-only" selected>analyze-only (default)</option>
            <option value="archive">archive</option>
            <option value="faithful-offline">faithful-offline</option>
            <option value="editable-reconstruction">editable-reconstruction (verified domain)</option>
          </select>
          <input id="max-pages" type="number" value="10" min="1" max="100" style="width:110px" title="Max Pages" />
          <input id="max-depth" type="number" value="1" min="0" max="5" style="width:110px" title="Max Depth" />
          <button id="submit-btn" type="submit">Start Capture</button>
        </div>
      </form>
      <p id="status-line" style="color:#94a3b8;margin-bottom:0">Enter an authorized HTTP/HTTPS URL to begin.</p>
    </section>
    <section id="results-panel" class="panel" style="display:none">
      <div class="tabs" id="tabs"></div>
      <div id="export-bar" style="margin-bottom:0.75rem"></div>
      <pre id="tab-output"></pre>
    </section>
  </main>
  <script>
    const form = document.getElementById('capture-form');
    const statusLine = document.getElementById('status-line');
    const resultsPanel = document.getElementById('results-panel');
    const tabsEl = document.getElementById('tabs');
    const outputEl = document.getElementById('tab-output');
    const exportBar = document.getElementById('export-bar');
    const tabList = [
      ['overview', 'Overview', ''],
      ['pages', 'Pages', '/pages'],
      ['assets', 'Assets', '/assets'],
      ['technologies', 'Technologies', '/technologies'],
      ['languages', 'Languages', '/languages'],
      ['api-map', 'API Explorer', '/api-map'],
      ['design-system', 'Design System', '/design-system'],
      ['report', 'Quality Report', '/report']
    ];
    let activeCaptureId = null;

    async function loadTab(id, suffix, btn) {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      if (btn) btn.classList.add('active');
      const res = await fetch('/v1/captures/' + id + suffix);
      const data = await res.json();
      outputEl.textContent = JSON.stringify(data, null, 2);
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = document.getElementById('url-input').value;
      const mode = document.getElementById('capture-mode').value;
      const maxPages = Number(document.getElementById('max-pages').value);
      const maxDepth = Number(document.getElementById('max-depth').value);
      statusLine.textContent = 'Running capture (' + mode + ')...';
      const res = await fetch('/v1/captures', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, mode, maxPages, maxDepth })
      });
      const data = await res.json();
      if (!res.ok) {
        statusLine.textContent = 'Error: ' + (data.error?.message || 'Request failed');
        return;
      }
      activeCaptureId = data.id;
      statusLine.textContent = 'Capture ' + data.id + ' status: ' + data.status;
      resultsPanel.style.display = 'block';
      exportBar.innerHTML = '<a href="/v1/captures/' + data.id + '/export" style="color:#38bdf8">Download ZIP Export</a>';
      tabsEl.innerHTML = '';
      tabList.forEach(([key, label, suffix], idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tab' + (idx === 0 ? ' active' : '');
        b.textContent = label;
        b.onclick = () => loadTab(activeCaptureId, suffix, b);
        tabsEl.appendChild(b);
      });
      loadTab(activeCaptureId, '', tabsEl.firstChild);
    });
  </script>
</body>
</html>`;

function deriveRequesterId(c: Context): string {
  const headerKey = c.req.header('x-api-key');
  const auth = c.req.header('authorization');
  const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
  const token = headerKey || bearer;
  if (token) {
    return `key_${crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)}`;
  }
  const ip = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  return `ip_${ip}`;
}

export function createApp(config: ServerConfig): Hono {
  const app = new Hono();
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  const rpm = config.rateLimitRpm ?? 60;

  const getOwnedJob = (c: Context): { job?: CaptureJobState; errorResponse?: Response } => {
    const job = config.orchestrator.getJob(c.req.param('id') ?? '');
    if (!job) {
      return { errorResponse: c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404) };
    }
    const requesterId = deriveRequesterId(c);
    if (job.ownerId !== requesterId) {
      return { errorResponse: c.json({ error: { code: 'FORBIDDEN', message: 'Access denied to this capture' } }, 403) };
    }
    return { job };
  };

  app.get('/', (c) => c.html(DASHBOARD_HTML));
  app.get('/health', (c) => c.json({ ok: true, service: 'webrebuilder', version: '0.1.0' }));

  // Auth & Rate Limit middleware for /v1/*
  app.use('/v1/*', async (c, next) => {
    const ip = c.req.header('x-forwarded-for') ?? 'local';
    const now = Date.now();
    const bucket = rateBuckets.get(ip);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    } else {
      bucket.count++;
      if (bucket.count > rpm) {
        return c.json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }, 429);
      }
    }

    if (config.apiKey) {
      const headerKey = c.req.header('x-api-key');
      const auth = c.req.header('authorization');
      const bearer = auth?.startsWith('Bearer ') ? auth.slice(7) : undefined;
      if (headerKey !== config.apiKey && bearer !== config.apiKey) {
        return c.json({ error: { code: 'UNAUTHORIZED', message: 'Valid API key required' } }, 401);
      }
    }

    return next();
  });

  app.post('/v1/captures', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON' } }, 400);
    }

    const parsed = createCaptureSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: { code: 'VALIDATION_ERROR', message: parsed.error.issues.map((i) => i.message).join('; ') } },
        400
      );
    }

    try {
      const requesterId = deriveRequesterId(c);
      const captureOpts = {
        url: parsed.data.url,
        ...(parsed.data.mode !== undefined ? { mode: parsed.data.mode } : {}),
        ...(parsed.data.maxPages !== undefined ? { maxPages: parsed.data.maxPages } : {}),
        ...(parsed.data.maxDepth !== undefined ? { maxDepth: parsed.data.maxDepth } : {}),
        ...(parsed.data.enableBrowser !== undefined ? { enableBrowser: parsed.data.enableBrowser } : {}),
        ...(parsed.data.reconstruct !== undefined ? { reconstruct: parsed.data.reconstruct } : {}),
        ...(parsed.data.targetStackOverride !== undefined ? { targetStackOverride: parsed.data.targetStackOverride } : {}),
        ...(parsed.data.fidelityLevel !== undefined ? { fidelityLevel: parsed.data.fidelityLevel } : {}),
        ...(parsed.data.aiConsent !== undefined ? { aiConsent: parsed.data.aiConsent } : {}),
        ...(parsed.data.costLimits !== undefined
          ? {
              costLimits: {
                ...(parsed.data.costLimits.maxBrowserMinutes !== undefined
                  ? { maxBrowserMinutes: parsed.data.costLimits.maxBrowserMinutes }
                  : {}),
                ...(parsed.data.costLimits.maxStorageBytes !== undefined
                  ? { maxStorageBytes: parsed.data.costLimits.maxStorageBytes }
                  : {}),
                ...(parsed.data.costLimits.maxLlmTokens !== undefined
                  ? { maxLlmTokens: parsed.data.costLimits.maxLlmTokens }
                  : {})
              }
            }
          : {}),
        ...(parsed.data.scope !== undefined
          ? {
              scope: {
                ...(parsed.data.scope.includePaths ? { includePaths: parsed.data.scope.includePaths } : {}),
                ...(parsed.data.scope.excludePaths ? { excludePaths: parsed.data.scope.excludePaths } : {})
              }
            }
          : {})
      };

      if (parsed.data.async) {
        const job = await config.orchestrator.createCaptureJobQueued(captureOpts, requesterId);
        return c.json(
          {
            id: job.id,
            status: job.status,
            progress: job.progress,
            eventsUrl: `/v1/captures/${job.id}/events`,
            resultUrl: `/v1/captures/${job.id}`,
            createdAt: job.createdAt
          },
          202
        );
      }

      const job = await config.orchestrator.createAndRunCapture(captureOpts, requesterId);
      return c.json(
        {
          id: job.id,
          status: job.status,
          progress: job.progress,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
          ...(job.error ? { error: job.error } : {}),
          ...(job.reconstruction ? { reconstruction: job.reconstruction } : {})
        },
        201
      );
    } catch (err) {
      if (err instanceof SecurityError) {
        return c.json({ error: { code: 'SSRF_BLOCKED', message: err.message } }, 400);
      }
      return c.json(
        { error: { code: 'CAPTURE_FAILED', message: err instanceof Error ? err.message : 'Capture failed' } },
        500
      );
    }
  });

  app.get('/v1/captures', (c) => {
    const requesterId = deriveRequesterId(c);
    const q = c.req.query('q')?.toLowerCase();
    const tag = c.req.query('tag')?.toLowerCase();
    const list = config.orchestrator
      .listJobs()
      .filter((j) => {
        if (j.ownerId !== requesterId) return false;
        if (q && !j.options.url.toLowerCase().includes(q) && !j.id.toLowerCase().includes(q)) return false;
        if (tag && !j.tags.some((t) => t.toLowerCase() === tag)) return false;
        return true;
      })
      .map((j) => ({
        id: j.id,
        url: j.options.url,
        mode: j.options.mode ?? 'analyze-only',
        status: j.status,
        tags: j.tags,
        createdAt: j.createdAt
      }));
    return c.json({ captures: list });
  });

  app.patch('/v1/captures/:id/tags', async (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const body = (await c.req.json().catch(() => null)) as { tags?: unknown } | null;
    if (!body || !Array.isArray(body.tags) || !body.tags.every((t) => typeof t === 'string')) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'tags must be an array of strings' } }, 400);
    }
    job.tags = [...new Set(body.tags.map((t) => t.trim()).filter(Boolean))];
    config.orchestrator.saveJobState(job);
    return c.json({ id: job.id, tags: job.tags });
  });

  app.get('/v1/captures/:id/dependencies', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const depPath = resolveSafeWorkspacePath(job.workspaceDir, 'reports/dependency-graph.json');
    if (!fs.existsSync(depPath)) return c.json({ nodes: [], edges: [] });
    return c.json(JSON.parse(fs.readFileSync(depPath, 'utf8')));
  });

  app.post('/v1/captures/:id/analyze', async (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    await config.orchestrator.executeJob(job);
    return c.json({ id: job.id, status: job.status, primaryStack: job.technologyReport?.primaryStack ?? null });
  });

  app.post('/v1/captures/:id/reconstruct', async (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const requesterId = deriveRequesterId(c);
    const domain = new URL(job.options.url).hostname;
    if (!config.orchestrator.ownershipGuard.isDomainVerified(domain, requesterId)) {
      return c.json(
        { error: { code: 'DOMAIN_VERIFICATION_REQUIRED', message: `Domain "${domain}" must be verified before reconstruction.` } },
        403
      );
    }
    job.options.mode = 'editable-reconstruction';
    job.options.reconstruct = true;
    await config.orchestrator.executeJob(job);
    return c.json({ id: job.id, status: job.status, reconstruction: job.reconstruction ?? null });
  });

  app.get('/v1/captures/:id', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json({
      id: job.id,
      url: job.options.url,
      mode: job.options.mode ?? 'analyze-only',
      status: job.status,
      progress: job.progress,
      primaryStack: job.technologyReport?.primaryStack ?? null,
      primaryLanguage: job.languageReport?.primaryLanguage ?? null,
      reconstruction: job.reconstruction ?? null,
      qualityScore: job.qualityReport?.overallScore ?? null
    });
  });

  app.get('/v1/captures/:id/pages', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json({ pages: job.manifest?.pages ?? [] });
  });

  app.get('/v1/captures/:id/assets', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json({
      assets: job.manifest?.assets ?? [],
      missingResources: job.manifest?.missingResources ?? []
    });
  });

  app.get('/v1/captures/:id/technologies', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json(job.technologyReport ?? { detections: [] });
  });

  app.get('/v1/captures/:id/languages', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json(job.languageReport ?? { pages: [] });
  });

  app.get('/v1/captures/:id/api-map', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json(job.apiMapReport ?? { endpoints: [] });
  });

  app.get('/v1/captures/:id/design-system', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json(job.designSystem ?? {});
  });

  app.get('/v1/captures/:id/report', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json({
      quality: job.qualityReport ?? null,
      fidelity: job.fidelityReport ?? null
    });
  });

  app.get('/v1/captures/:id/har', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json(job.harLog ?? { log: { version: '1.2', entries: [] } });
  });

  app.get('/v1/captures/:id/screenshots', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    return c.json({ screenshots: job.screenshots ?? [] });
  });

  app.post('/v1/captures/:id/resume', async (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    if (job.status === 'completed') {
      return c.json({ id: job.id, status: job.status, message: 'Already completed' });
    }
    await config.orchestrator.executeJob(job);
    return c.json({ id: job.id, status: job.status });
  });

  app.get('/v1/captures/:id/export', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const format = c.req.query('format')?.toLowerCase();
    if (format === 'wacz') {
      const nodeStream = config.orchestrator.createExportWaczStream(job.id);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        headers: {
          'Content-Type': 'application/wacz',
          'Content-Disposition': `attachment; filename="${job.id}.wacz"`
        }
      });
    }
    const nodeStream = config.orchestrator.createExportZipStream(job.id);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${job.id}.zip"`
      }
    });
  });

  app.get('/v1/captures/:id/wacz', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const nodeStream = config.orchestrator.createExportWaczStream(job.id);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      headers: {
        'Content-Type': 'application/wacz',
        'Content-Disposition': `attachment; filename="${job.id}.wacz"`
      }
    });
  });

  app.post('/v1/captures/:id/cancel', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const ok = config.orchestrator.cancelJob(job.id, job.ownerId);
    if (!ok) return c.json({ error: { code: 'CANNOT_CANCEL', message: 'Capture already finished' } }, 400);
    return c.json({ cancelled: true });
  });

  app.get('/v1/captures/:id/events', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const payload = `event: progress\ndata: ${JSON.stringify({ id: job.id, status: job.status, progress: job.progress })}\n\n`;
    return new Response(payload, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }
    });
  });

  app.post('/v1/domains/verification', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = issueVerificationSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Valid domain is required' } }, 400);
    }
    const requesterId = deriveRequesterId(c);
    const token = config.orchestrator.ownershipGuard.issueToken(parsed.data.domain, requesterId);
    return c.json(token, 201);
  });

  app.post('/v1/domains/verification/verify', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = verifyOwnershipSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Valid domain is required' } }, 400);
    }
    const requesterId = deriveRequesterId(c);
    try {
      const verified = await config.orchestrator.ownershipGuard.verifyDomainOwnership({
        domain: parsed.data.domain,
        requesterId,
        ...(parsed.data.originUrl ? { originUrl: parsed.data.originUrl } : {})
      });
      return c.json(verified);
    } catch (err) {
      return c.json(
        { error: { code: 'VERIFICATION_FAILED', message: err instanceof Error ? err.message : 'Verification failed' } },
        403
      );
    }
  });

  app.delete('/v1/captures/:id', (c) => {
    const { job, errorResponse } = getOwnedJob(c);
    if (errorResponse || !job) return errorResponse!;
    const deleted = config.orchestrator.deleteJob(job.id, job.ownerId);
    if (!deleted) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({ deleted: true });
  });

  return app;
}
