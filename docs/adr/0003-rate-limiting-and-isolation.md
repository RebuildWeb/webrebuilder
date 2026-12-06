# ADR 0003: Rate Limiting & Browser Isolation

- **Status:** Accepted
- **Decision:** Current rate limiting in `src/server/app.ts` is an in-memory per-instance sliding window; multi-instance production deployments must replace it with a shared store (Redis/KV). Playwright browser execution (`src/capture/browser-engine.ts`) enforces `context.route()` SSRF checks on every sub-request and must run in an isolated container in production.
