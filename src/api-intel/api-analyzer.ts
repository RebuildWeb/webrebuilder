import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { redactHeaders, redactSecretText, resolveSafeWorkspacePath } from '../security/ssrf.js';
import type { ApiClassification, ApiMapReport, DiscoveredEndpoint } from '../types/api.js';
import type { NetworkObservation } from '../types/capture.js';
import type { TechnologyReport } from '../types/technology.js';

function inferSchemaFromValue(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    return {
      type: 'array',
      items: value.length > 0 ? inferSchemaFromValue(value[0]) : { type: 'object' }
    };
  }
  if (value !== null && typeof value === 'object') {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      props[k] = inferSchemaFromValue(v);
    }
    return { type: 'object', properties: props };
  }
  if (typeof value === 'number') return { type: 'number' };
  if (typeof value === 'boolean') return { type: 'boolean' };
  return { type: 'string' };
}

function writeSafe(workspaceDir: string, relPath: string, content: string): void {
  const full = resolveSafeWorkspacePath(workspaceDir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

export function analyzeAndGenerateApi(params: {
  captureId: string;
  rootUrl: string;
  workspaceDir: string;
  pages: Array<{ url: string; html: string }>;
  scripts: Array<{ url: string; content: string }>;
  networkObservations: NetworkObservation[];
  technologyReport?: TechnologyReport;
}): { report: ApiMapReport; openApiYaml: string; generatedFiles: string[] } {
  const endpointMap = new Map<string, DiscoveredEndpoint>();
  let redactedFieldsCount = 0;

  // 1. From live browser network observations
  for (const obs of params.networkObservations) {
    const { redactedCount: hCount } = redactHeaders(obs.requestHeaders);
    redactedFieldsCount += hCount;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(obs.url);
    } catch {
      continue;
    }

    const key = `${obs.method.toUpperCase()} ${parsedUrl.pathname}`;
    const existing = endpointMap.get(key);
    let parsedSample: unknown;
    let responseSchema: Record<string, unknown> | undefined;

    if (obs.responseBodySample) {
      const { text: cleanText, redactedCount: bCount } = redactSecretText(obs.responseBodySample);
      redactedFieldsCount += bCount;
      try {
        parsedSample = JSON.parse(cleanText);
        responseSchema = inferSchemaFromValue(parsedSample);
      } catch {
        parsedSample = cleanText.slice(0, 300);
      }
    }

    const isGraphql = parsedUrl.pathname.toLowerCase().includes('graphql');
    const classification: ApiClassification =
      obs.statusCode >= 200 && obs.statusCode < 400 ? 'ORIGINAL_OBSERVED' : 'UNAVAILABLE';

    if (!existing) {
      endpointMap.set(key, {
        id: `ep_${endpointMap.size + 1}`,
        method: obs.method.toUpperCase(),
        path: parsedUrl.pathname,
        fullUrl: `${parsedUrl.origin}${parsedUrl.pathname}`,
        kind: isGraphql ? 'graphql' : 'rest',
        classification,
        statusCodesObserved: [obs.statusCode],
        queryParams: [...parsedUrl.searchParams.keys()],
        ...(responseSchema ? { responseSchema } : {}),
        ...(parsedSample !== undefined ? { sampleResponse: parsedSample } : {}),
        notes: ['Captured from runtime network traffic; sensitive headers redacted.']
      });
    } else if (!existing.statusCodesObserved.includes(obs.statusCode)) {
      existing.statusCodesObserved.push(obs.statusCode);
    }
  }

  // 2. Static form discovery in HTML
  for (const page of params.pages) {
    const $ = cheerio.load(page.html);
    $('form').each((_i, el) => {
      const action = $(el).attr('action') || page.url;
      const method = ($(el).attr('method') || 'POST').toUpperCase();
      let formUrl: URL;
      try {
        formUrl = new URL(action, page.url);
      } catch {
        return;
      }
      const key = `${method} ${formUrl.pathname}`;
      if (!endpointMap.has(key)) {
        const fields: Record<string, unknown> = {};
        $(el)
          .find('input[name], textarea[name], select[name]')
          .each((_j, input) => {
            const name = $(input).attr('name');
            if (name) fields[name] = { type: 'string' };
          });

        const isPayment = /checkout|payment|stripe|paypal|billing/i.test(formUrl.pathname);
        endpointMap.set(key, {
          id: `ep_${endpointMap.size + 1}`,
          method,
          path: formUrl.pathname,
          fullUrl: `${formUrl.origin}${formUrl.pathname}`,
          kind: 'form',
          classification: isPayment ? 'REQUIRES_EXTERNAL_SERVICE' : 'MOCK_IMPLEMENTATION',
          statusCodesObserved: [],
          queryParams: [],
          requestSchema: { type: 'object', properties: fields },
          notes: [
            isPayment
              ? 'Payment/checkout endpoint detected; cannot be replicated locally and requires an authorized external payment provider.'
              : 'Discovered from HTML <form> element; local mock handler generated.'
          ]
        });
      }
    });
  }

  // 3. Static fetch/API path hints in JS bundles
  for (const script of params.scripts) {
    const matches = script.content.matchAll(/["'`](\/api\/[a-zA-Z0-9_/-]+|\/graphql)["'`]/g);
    for (const m of matches) {
      const apiPath = m[1]!;
      const key = `GET ${apiPath}`;
      if (!endpointMap.has(key)) {
        endpointMap.set(key, {
          id: `ep_${endpointMap.size + 1}`,
          method: 'GET',
          path: apiPath,
          fullUrl: new URL(apiPath, params.rootUrl).toString(),
          kind: apiPath.includes('graphql') ? 'graphql' : 'rest',
          classification: 'MOCK_IMPLEMENTATION',
          statusCodesObserved: [],
          queryParams: [],
          responseSchema: {
            type: 'object',
            properties: {
              status: { type: 'string' },
              source: { type: 'string' },
              data: { type: 'array', items: { type: 'object' } }
            }
          },
          notes: ['Static API path reference found in JavaScript bundle; local mock endpoint generated.']
        });
      }
    }
  }

  const endpoints = [...endpointMap.values()];
  const backendTech = params.technologyReport?.primaryStack.backend ?? 'UNKNOWN';
  const recommendedBackendAdapter =
    backendTech === 'PHP'
      ? 'PHP / Laravel (Suggested — local mock generated in Node.js/Hono)'
      : 'Node.js + Hono (Local mock implementation — not original backend)';

  const report: ApiMapReport = {
    captureId: params.captureId,
    generatedAt: new Date().toISOString(),
    baseUrl: params.rootUrl,
    endpoints,
    redactedFieldsCount,
    recommendedBackendAdapter
  };

  // Build OpenAPI 3.0.3 YAML
  const pathsYaml =
    endpoints.length === 0
      ? '  /health:\n    get:\n      summary: Local mock health check\n      responses:\n        "200":\n          description: OK\n'
      : endpoints
          .map((ep) => {
            const safePath = ep.path.startsWith('/') ? ep.path : `/${ep.path}`;
            return `  ${safePath}:\n    ${ep.method.toLowerCase()}:\n      summary: "${ep.classification} endpoint (${ep.kind})"\n      responses:\n        "200":\n          description: "Mock or observed response"\n`;
          })
          .join('');

  const openApiYaml = `openapi: 3.0.3
info:
  title: WebRebuilder API Map (${params.captureId})
  version: 0.1.0
  description: >
    Auto-generated API contract from observed traffic and static endpoint discovery.
    Endpoints marked MOCK_IMPLEMENTATION are locally synthesized and do not represent original backend source code.
servers:
  - url: http://localhost:4000
    description: Local generated mock server
paths:
${pathsYaml}`;

  const generatedFiles: string[] = [
    'reports/api-map.json',
    'api/openapi.yaml',
    'api/generated/server.ts'
  ];

  writeSafe(params.workspaceDir, 'reports/api-map.json', JSON.stringify(report, null, 2));
  writeSafe(params.workspaceDir, 'api/openapi.yaml', openApiYaml);

  // Generate runnable local Hono mock backend
  const routeLines = endpoints
    .filter((ep) => ep.classification !== 'REQUIRES_EXTERNAL_SERVICE')
    .map((ep) => {
      const m = ep.method.toLowerCase();
      const methodFn = ['get', 'post', 'put', 'delete', 'patch'].includes(m) ? m : 'get';
      const fixturePayload = ep.sampleResponse ?? {
        classification: ep.classification,
        endpoint: ep.path,
        mock: true,
        items: []
      };
      const fixtureRel = `api/fixtures/${ep.id}.json`;
      generatedFiles.push(fixtureRel);
      writeSafe(params.workspaceDir, fixtureRel, JSON.stringify(fixturePayload, null, 2));

      return `app.${methodFn}('${ep.path.replace(/'/g, '')}', (c) => c.json(${JSON.stringify(fixturePayload)}));`;
    })
    .join('\n');

  const mockServerTs = `import { Hono } from 'hono';

// Generated by WebRebuilder — local mock backend (not original server source code)
const app = new Hono();

app.get('/health', (c) => c.json({ ok: true, mode: 'mock_implementation' }));
${routeLines}

export default app;
`;
  writeSafe(params.workspaceDir, 'api/generated/server.ts', mockServerTs);

  return { report, openApiYaml, generatedFiles };
}
