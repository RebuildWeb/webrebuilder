# WebRebuilderBot Crawler Policy

- **Fixed User-Agent:** `WebRebuilderBot/0.1 (+https://rebuildweb.github.io/crawler/)` (not user-configurable).
- **Public Info Page:** https://rebuildweb.github.io/crawler/
- **RFC 9309 Compliance:** Honors `User-agent`, `Allow`, `Disallow`, `Crawl-delay`, `Retry-After` (numeric seconds and HTTP-date), and stops immediately on anti-bot/CAPTCHA challenges.
- **Content-Signal Directives:** Parses `Content-Signal` (`ai-train`, `ai-input`, `search`) in `robots.txt`; when `ai-train=no` or `ai-input=no`, reconstruction and AI analysis are disabled and recorded in `reports/capture-report.json`.
- **How to Block:**
  ```text
  User-agent: WebRebuilderBot
  Disallow: /
  ```
- **Abuse Contact:** `abuse@rebuildweb.org` or https://rebuildweb.github.io/acceptable-use/
