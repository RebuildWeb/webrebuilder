# Third-Party Notices

## Runtime Dependencies

WebRebuilder uses the following open-source runtime dependencies, all under permissive licenses:

| Package | License | Purpose |
| --- | --- | --- |
| `hono` | MIT | REST API routing and middleware |
| `@hono/node-server` | MIT | Node.js HTTP server adapter for Hono |
| `zod` | MIT | Request and configuration schema validation |
| `cheerio` | MIT | Static HTML parsing and DOM traversal |
| `archiver` | MIT | Streaming ZIP archive generation |
| `playwright` (optional) | Apache-2.0 | Optional headless browser rendering and screenshot capture |

## Technology Fingerprints

All technology detection rules in `src/detection/technology-engine.ts` are original implementations authored for RebuildWeb under the MIT License. No fingerprint databases or GPL-licensed code from Wappalyzer or WhatWeb are included.

