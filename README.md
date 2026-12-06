# WebRebuilder

**Open-source website capture, evidence-based technology detection, multilingual analysis, API synthesis, and native-stack project reconstruction.**

Part of the [RebuildWeb](https://github.com/RebuildWeb) ecosystem &middot; [Organization Website](https://rebuildweb.github.io/) &middot; [Product Page](https://rebuildweb.github.io/products/webrebuilder/)

---

## Purpose

WebRebuilder is an API-first developer platform that inspects an authorized HTTP/HTTPS URL through a deterministic pipeline:

```text
CAPTURE -> DETECT -> UNDERSTAND -> ORGANIZE -> GENERATE -> VALIDATE -> EXPORT
```

Unlike basic HTML downloaders, WebRebuilder:

1. **Captures accessible resources** with OWASP SSRF protections, canonical URL normalization, and SHA-256 content deduplication.
2. **Detects technologies with verifiable evidence** across HTTP headers, HTML DOM, script bundles, and CSS patterns—never guessing unobservable backend languages or databases.
3. **Analyzes languages per page** (`html lang`, `hreflang`, URL routes, and text heuristics) while preserving multilingual routes and RTL layouts.
4. **Synthesizes missing API contracts** by redacting sensitive headers/tokens, generating `openapi.yaml`, and scaffolding local mock handlers.
5. **Reconstructs projects in their native stack** (`Next.js`, `React + Vite`, `Vue + Vite`, `Nuxt`, `WordPress`, `Vanilla HTML/CSS/JS`) without silently switching frameworks.
6. **Separates original from generated files** across `original/`, `offline/`, `reconstructed/`, `reports/`, `api/`, and `manifest.json`.

---

## Feature Status

| Capability | Status | Notes |
| --- | --- | --- |
| Static Crawler, Dependency Graph & Asset Capture | **Available** | Cheerio parser, `srcset`/CSS `url()`/`@import`, RFC 9309 `robots.txt`, SHA-256 manifest, `dependency-graph.json` |
| OWASP SSRF, DNS Pinning & Zip Slip Guards | **Available** | DNS-pinned HTTP requests, alternative IP blocking, archive size/ratio limits, ownership verification, audit log |
| Streaming ZIP Export & Async REST API | **Available** | True `PassThrough` ZIP streaming, `202 Accepted` async jobs, SSE progress, API key auth, rate limiting |
| Evidence-Based Technology Detection | **Experimental** | Clean-room local rule engine with observable evidence; not yet benchmarked on a large public corpus |
| Multilingual & RTL Detection | **Experimental** | Page-level detection across EN, TR, DE, FR, ES, PT, AR, JA, ZH, RU; Lingua adapter planned |
| API Map & OpenAPI 3.0.3 Synthesis | **Experimental** | Form/script/network extraction, secret redaction, OpenAPI YAML, local Hono mock routes |
| Native-Stack Project Reconstruction | **Experimental** | Multi-page starter scaffolds for `nextjs`, `react-vite`, `vue-vite`, `nuxt`, `wordpress`, `vanilla` |
| Playwright Browser Engine | **Experimental** | `context.route()` sub-request filtering & screenshots when Chromium is installed; egress proxy isolation planned |
| AI Agents, Visual Pixel-Diff & Persistent DB/Queue | **Planned** | LLM provider adapter, pixel-diff parity, and SQLite/PostgreSQL + durable queue |

---

## Requirements & Installation

- **Node.js** `>= 20.0.0`
- **npm** `>= 10.0.0`

```bash
git clone https://github.com/RebuildWeb/webrebuilder.git
cd webrebuilder
npm install
npm run build
```

Optional browser rendering (for SPAs and screenshots):

```bash
npx playwright install chromium
```

---

## Configuration

Copy `.env.example` to `.env` and adjust as needed:

```bash
cp .env.example .env
```

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP port for the REST API and Dashboard UI |
| `HOST` | No | `127.0.0.1` | Bind address |
| `WEBREBUILDER_API_KEY` | No | _(empty)_ | Optional API key enforced on `/v1/*` via `X-API-Key` or `Bearer` token |
| `WEBREBUILDER_WORKSPACES_DIR` | No | `./workspaces` | Directory where capture workspaces are written |
| `WEBREBUILDER_MAX_PAGES` | No | `25` | Default maximum pages per capture |
| `WEBREBUILDER_MAX_DEPTH` | No | `2` | Default maximum link depth |
| `WEBREBUILDER_REQUEST_TIMEOUT_MS` | No | `15000` | Per-request fetch timeout in milliseconds |
| `WEBREBUILDER_MAX_RESPONSE_BYTES` | No | `10485760` | Maximum response size in bytes (10 MiB) |
| `WEBREBUILDER_MAX_REDIRECTS` | No | `5` | Maximum HTTP redirect hops per request |
| `WEBREBUILDER_RATE_LIMIT_RPM` | No | `60` | Per-IP requests per minute on `/v1/*` |
| `WEBREBUILDER_ENABLE_BROWSER` | No | `false` | Enable Playwright browser capture when Chromium is available |

Never commit `.env` or real API keys to version control.

---

## Usage

### Run the REST API & Dashboard UI

```bash
npm run dev
# Production:
npm run build && npm start
```

Open `http://127.0.0.1:3000` in your browser for the interactive Dashboard UI.

### CLI Usage

```bash
npm run cli -- capture https://example.com --max-pages 10 --max-depth 1 --zip
```

### REST API Examples

Start a capture:

```bash
curl -X POST http://127.0.0.1:3000/v1/captures \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://example.com",
    "maxPages": 10,
    "maxDepth": 1,
    "reconstruct": true
  }'
```

Inspect results:

```bash
curl http://127.0.0.1:3000/v1/captures/<captureId>
curl http://127.0.0.1:3000/v1/captures/<captureId>/technologies
curl http://127.0.0.1:3000/v1/captures/<captureId>/languages
curl http://127.0.0.1:3000/v1/captures/<captureId>/api-map
curl http://127.0.0.1:3000/v1/captures/<captureId>/report
curl -o export.zip http://127.0.0.1:3000/v1/captures/<captureId>/export
```

---

## Generated Workspace Structure

```text
workspaces/<captureId>/
├── original/          # Immutable captured HTML, CSS, JS, images, fonts, media
├── offline/           # Path-rewritten static archive for offline viewing
├── reconstructed/     # Generated native-stack project matching detected technologies
├── api/
│   ├── openapi.yaml   # OpenAPI 3.0.3 contract
│   ├── fixtures/      # Redacted JSON fixtures
│   └── generated/     # Local Hono mock server (not original backend code)
├── reports/
│   ├── technology-report.json
│   ├── language-report.json
│   ├── api-map.json
│   ├── design-system.json
│   ├── design-system.md
│   ├── components-analysis.md
│   ├── missing-resources.json
│   ├── page-inventory.json
│   └── quality-report.json
└── manifest.json
```

---

## Testing & Quality Checks

```bash
npm run typecheck
npm run lint
npm test
npm run check
```

---

## Security & Known Limitations

- **SSRF Protection:** Only `http://` and `https://` URLs are accepted. Loopback, RFC 1918 private networks, link-local/cloud metadata IPs, and private IPv6 ranges are blocked before connection and across every redirect hop.
- **No Private Backend Recovery:** A public URL only exposes HTTP responses and client-side assets. Unobservable backend languages, databases, and payment processors are reported as `UNKNOWN` or `REQUIRES_EXTERNAL_SERVICE`.
- **Archive Safety:** Workspace writes enforce canonical path containment to prevent Zip Slip and path traversal.

---

## Contributing & License

Contributions are welcome! Please read [https://rebuildweb.github.io/contributing/](https://rebuildweb.github.io/contributing/) before opening a pull request.

- **License:** [MIT](./LICENSE)
- **Third-Party Notices:** [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)
