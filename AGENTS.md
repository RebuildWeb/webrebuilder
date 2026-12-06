# AGENTS.md — Contributor & Agent Guidelines

1. **Truthfulness:** Never claim a feature is `Available` unless automated tests pass in CI. Mark unimplemented or unverified capabilities as `Experimental` or `Planned`.
2. **Clean-Room Rules:** All technology fingerprints in `src/detection/technology-engine.ts` must be authored from scratch with verifiable evidence notes. Do not copy patterns from Wappalyzer, WhatWeb, or GPL-licensed forks.
3. **Security First:** Never bypass SSRF, DNS pinning, `robots.txt` (RFC 9309), or anti-bot challenges.
4. **Source Separation:** Never mutate `original/`. Reconstructed projects live in `reconstructed/` and must include `RECONSTRUCTION_NOTICE.md`.
5. **Verification:** Run `npm run lint && npm run check` before committing.
