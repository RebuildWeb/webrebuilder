# WebRebuilder Architecture

WebRebuilder follows a modular pipeline:

`CAPTURE -> DETECT -> UNDERSTAND -> ORGANIZE -> GENERATE -> VALIDATE -> EXPORT`

- **Security (`src/security/`):** DNS-pinned SSRF guard (`ssrf.ts`), export archive limits (`archive-guard.ts`), domain ownership verification & audit logging (`ownership.ts`).
- **Capture (`src/capture/`):** Static Cheerio crawler (`crawler.ts`), RFC 9309 `robots.txt` & challenge detector (`robots.ts`), optional Playwright adapter (`browser-engine.ts`), and orchestrator (`orchestrator.ts`).
- **Detection (`src/detection/`):** Clean-room technology fingerprint engine (`technology-engine.ts`), multi-signal language detector (`language-engine.ts`), and CSS/DOM design token extractor (`design-system.ts`).
- **API Intelligence (`src/api-intel/`):** Endpoint extraction, secret redaction, OpenAPI 3.0.3 YAML generation, and local Hono mock routes (`api-analyzer.ts`).
- **Reconstruction (`src/reconstruction/`):** Stack-locked `ProjectGeneratorAdapter` registry (`project-builder.ts`). Note: reconstruction is a DOM/asset approximation unless source maps are captured; server-side templates (PHP, Liquid) are never recovered from public HTML.
- **Server & CLI (`src/server/`, `src/cli/`):** Hono REST API, dashboard UI, and CLI.
