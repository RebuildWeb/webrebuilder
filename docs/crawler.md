# WebRebuilderBot Crawler Policy

- **Fixed User-Agent:** `WebRebuilderBot/0.1 (+https://rebuildweb.github.io/crawler/)` (not user-configurable).
- **Public Info Page:** https://rebuildweb.github.io/crawler/
- **RFC 9309 Compliance:** Honors `User-agent`, `Allow`, `Disallow`, `Crawl-delay`, `Retry-After` (numeric seconds and HTTP-date), and stops immediately on anti-bot/CAPTCHA challenges.
- **Content-Signal & Content-Usage Directives:** Parses `Content-Signal` (`ai-train`, `ai-input`, `search`) and IETF AIPREF `Content-Usage` (`train-ai`, `ai-use`, `genai`) in `robots.txt`:
  - `ai-train=no` / `train-ai=n`: Disallows model training (`aiTrainingAllowed: false`); standard archiving remains permitted.
  - `ai-input=no` / `ai-use=n`: Disallows AI analysis and reconstruction (`aiInputAndReconstructionAllowed: false`).
  - `search=no`: Disallows search indexing (`searchIndexingAllowed: false`).
  - Unrecognized or ambiguous directives are explicitly reported in `reports/capture-report.json`.
- **How to Block:**
  ```text
  User-agent: WebRebuilderBot
  Disallow: /
  ```
- **Abuse Contact:** `abuse@rebuildweb.org` or https://rebuildweb.github.io/acceptable-use/
