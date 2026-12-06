import path from 'node:path';
import { serve } from '@hono/node-server';
import { CaptureOrchestrator } from '../capture/orchestrator.js';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? '3000');
const hostname = process.env.HOST ?? '127.0.0.1';
const workspacesDir = path.resolve(process.env.WEBREBUILDER_WORKSPACES_DIR ?? './workspaces');
const apiKey = process.env.WEBREBUILDER_API_KEY || undefined;
const rateLimitRpm = Number(process.env.WEBREBUILDER_RATE_LIMIT_RPM ?? '60');

const allowedDomains = (process.env.WEBREBUILDER_ALLOWED_DOMAINS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const orchestrator = new CaptureOrchestrator(workspacesDir, {
  ...(allowedDomains.length > 0 ? { allowedDomains } : {}),
  maxRedirects: Number(process.env.WEBREBUILDER_MAX_REDIRECTS ?? '5'),
  timeoutMs: Number(process.env.WEBREBUILDER_REQUEST_TIMEOUT_MS ?? '15000'),
  maxBytes: Number(process.env.WEBREBUILDER_MAX_RESPONSE_BYTES ?? String(10 * 1024 * 1024))
});

const app = createApp({
  orchestrator,
  ...(apiKey ? { apiKey } : {}),
  rateLimitRpm
});

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`WebRebuilder server listening on http://${info.address}:${info.port}`);
});
