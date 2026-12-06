# AI Data Flow Disclosure

- **Current Status:** External LLM integration is **Planned** and **disabled by default**.
- **What Would Be Sent (When Enabled):** Only extracted DOM structure, visible text, or captured screenshots explicitly scoped to the authorized job.
- **Guardrails:**
  1. **Explicit Per-Capture Consent:** Requires `aiConsent: true` on the capture request.
  2. **Verified Domain Only:** Content from unverified domains is never sent to an external LLM.
  3. **Content-Signal Respect:** Sites signaling `ai-train=no` or `ai-input=no` in `robots.txt` are excluded from AI processing.
  4. **Opt-Out:** AI processing can be disabled globally or per capture.
