import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { z } from 'zod';
import { CaptureOrchestrator } from '../capture/orchestrator.js';
import { SecurityError } from '../security/ssrf.js';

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
      const maxPages = Number(document.getElementById('max-pages').value);
      const maxDepth = Number(document.getElementById('max-depth').value);
      statusLine.textContent = 'Running capture, detection, and reconstruction...';
      const res = await fetch('/v1/captures', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, maxPages, maxDepth, reconstruct: true })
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

export function createApp(config: ServerConfig): Hono {
  const app = new Hono();
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  const rpm = config.rateLimitRpm ?? 60;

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
        const job = await config.orchestrator.createCaptureJobQueued(captureOpts);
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

      const job = await config.orchestrator.createAndRunCapture(captureOpts);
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
    const q = c.req.query('q')?.toLowerCase();
    const tag = c.req.query('tag')?.toLowerCase();
    const list = config.orchestrator
      .listJobs()
      .filter((j) => {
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
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    const body = (await c.req.json().catch(() => null)) as { tags?: unknown } | null;
    if (!body || !Array.isArray(body.tags) || !body.tags.every((t) => typeof t === 'string')) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'tags must be an array of strings' } }, 400);
    }
    job.tags = [...new Set(body.tags.map((t) => t.trim()).filter(Boolean))];
    return c.json({ id: job.id, tags: job.tags });
  });

  app.get('/v1/captures/:id', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({
      id: job.id,
      url: job.options.url,
      status: job.status,
      progress: job.progress,
      primaryStack: job.technologyReport?.primaryStack ?? null,
      primaryLanguage: job.languageReport?.primaryLanguage ?? null,
      reconstruction: job.reconstruction ?? null,
      qualityScore: job.qualityReport?.overallScore ?? null
    });
  });

  app.get('/v1/captures/:id/pages', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({ pages: job.manifest?.pages ?? [] });
  });

  app.get('/v1/captures/:id/assets', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({
      assets: job.manifest?.assets ?? [],
      missingResources: job.manifest?.missingResources ?? []
    });
  });

  app.get('/v1/captures/:id/technologies', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json(job.technologyReport ?? { detections: [] });
  });

  app.get('/v1/captures/:id/languages', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json(job.languageReport ?? { pages: [] });
  });

  app.get('/v1/captures/:id/api-map', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json(job.apiMapReport ?? { endpoints: [] });
  });

  app.get('/v1/captures/:id/design-system', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json(job.designSystem ?? {});
  });

  app.get('/v1/captures/:id/report', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({
      quality: job.qualityReport ?? null,
      fidelity: job.fidelityReport ?? null
    });
  });

  app.get('/v1/captures/:id/har', (c) => {
    const job = config.orchestrator.getJob(c.req.param('id'));
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json(job.harLog ?? { log: { version: '1.2', entries: [] } });
  });

  app.get('/v1/captures/:id/export', (c) => {
    const id = c.req.param('id');
    const job = config.orchestrator.getJob(id);
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    const nodeStream = config.orchestrator.createExportZipStream(id);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${id}.zip"`
      }
    });
  });

  app.post('/v1/captures/:id/cancel', (c) => {
    const ok = config.orchestrator.cancelJob(c.req.param('id'));
    if (!ok) return c.json({ error: { code: 'CANNOT_CANCEL', message: 'Capture not found or already finished' } }, 404);
    return c.json({ cancelled: true });
  });

  app.get('/v1/captures/:id/events', (c) => {
    const id = c.req.param('id');
    const job = config.orchestrator.getJob(id);
    if (!job) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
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
    const token = config.orchestrator.ownershipGuard.issueToken(
      parsed.data.domain,
      parsed.data.requesterId ?? 'anonymous'
    );
    return c.json(token, 201);
  });

  app.post('/v1/domains/verification/verify', async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = verifyOwnershipSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: 'VALIDATION_ERROR', message: 'Valid domain is required' } }, 400);
    }
    try {
      const verified = await config.orchestrator.ownershipGuard.verifyDomainOwnership({
        domain: parsed.data.domain,
        requesterId: parsed.data.requesterId ?? 'anonymous',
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
    const deleted = config.orchestrator.deleteJob(c.req.param('id'));
    if (!deleted) return c.json({ error: { code: 'NOT_FOUND', message: 'Capture not found' } }, 404);
    return c.json({ deleted: true });
  });

  return app;
}
