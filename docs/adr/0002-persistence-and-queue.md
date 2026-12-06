# ADR 0002: Persistence & Job Queue

- **Status:** Proposed (local workspace storage active)
- **Decision:** Use Hono for the HTTP API (`src/server/app.ts`). Local single-node deployments use workspace filesystem artifacts; multi-instance deployments will introduce SQLite/PostgreSQL behind a repository interface and Redis/Cloudflare Queues for background jobs.
