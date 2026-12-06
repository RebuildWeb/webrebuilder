# Cost Model & Resource Limits

Each capture job tracks and bounds three primary cost dimensions:

| Dimension | Per-Capture Estimate | Configurable Limit |
| --- | --- | --- |
| **Browser Minutes** | ~0.25 min/page when `enableBrowser: true` (0 for static) | `costLimits.maxBrowserMinutes` |
| **Storage (Bytes)** | Sum of captured pages + deduplicated assets | `costLimits.maxStorageBytes` / `WEBREBUILDER_MAX_RESPONSE_BYTES` |
| **LLM Tokens** | `0` (LLM integration currently Planned) | `costLimits.maxLlmTokens` |

Per-user daily capture volume is bounded by `WEBREBUILDER_DAILY_CAPTURE_QUOTA` (configurable via `.env`).
