# Engineering Gap Analysis

**Date:** 2026-12-06  
**Scope:** `RebuildWeb/webrebuilder` (`main`) and `RebuildWeb/rebuildweb.github.io` (`main`)

## 1. Current Architecture

- **Runtime:** Node.js >= 20, TypeScript (strict mode), Hono HTTP server, Cheerio static HTML parser, Zod validation, Archiver ZIP packaging.
- **Storage:** In-memory `Map` for active capture jobs and verification tokens; local filesystem workspaces (`original/`, `offline/`, `reconstructed/`, `reports/`, `api/`, `manifest.json`).
- **Browser Engine:** Optional Playwright Chromium adapter (`src/capture/browser-engine.ts`), skipped in CI via `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`.

## 2. Implemented vs. Experimental vs. Planned

| Capability | Status | Reality Check |
| --- | --- | --- |
| Static Capture & Asset Pipeline | **Available** | Cheerio crawler, `srcset`/CSS `url()`/`@import`/media discovery, SHA-256 manifest, dependency graph. |
| SSRF, Zip Slip & Archive Guards | **Available** | DNS-pinned static HTTP requests, alternative IP blocking, archive size/ratio limits, ownership guard. |
| Streaming ZIP & Async REST API | **Available** | True `PassThrough` streaming ZIP export, `202 Accepted` async jobs, SSE progress, ownership endpoints. |
| Playwright Browser Engine | **Experimental** | `context.route()` filters sub-requests, but Chromium uses its own network stack (egress proxy/namespace isolation is **Planned**). |
| Technology Detection | **Experimental** | Clean-room local rule engine with evidence; not yet benchmarked on a large public corpus. |
| Language Detection | **Experimental** | Heuristic script/stopword detector across 10 languages; Lingua (Apache-2.0) sidecar/adapter is **Planned**. |
| API & Backend Synthesis | **Experimental** | Extracts forms/scripts/network observations, generates `openapi.yaml` and local Hono mock routes; no LLM integration yet. |
| Native-Stack Reconstruction | **Experimental** | Multi-page starter scaffolds for 6 stacks; does not run `npm build` on generated projects in CI yet. |
| Visual Pixel-Diff & AI Agents | **Planned** | Not yet implemented. |
| Persistent DB & Distributed Queue | **Planned** | Schema documented in `docs/data-model.md`; runtime currently uses in-memory `Map` + filesystem. |

## 3. Security & Scalability Gaps Identified

1. **Browser Egress Isolation:** `page.route()` / `context.route()` intercepts requests before Chromium's network stack, but does not replace OS-level network namespaces or an egress proxy for production multi-tenant workloads.
2. **In-Memory State:** `CaptureOrchestrator` job `Map`, `OwnershipAndAbuseGuard` token `Map`, and per-IP rate limiting do not share state across multiple server replicas.
3. **Auth Enforcement:** `WEBREBUILDER_API_KEY` is optional for local development; production deployments must enforce API keys or user accounts.
4. **Build Verification of Reconstructed Projects:** CI currently tests file generation, not `npm ci && npm run build` inside each reconstructed framework output.

## 4. Acceptance Criteria for Promotion to `Available`

- **Browser Engine:** Dedicated CI job with Chromium installed running multi-page capture and screenshot tests.
- **Technology & Language Detection:** Precision >= 0.90 and Recall >= 0.85 on a documented ground-truth corpus.
- **Native Reconstruction:** Automated `npm install && npm run build` passing inside generated outputs for each supported framework.
