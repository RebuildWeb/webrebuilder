# Technology Detection Evaluation

- **Detector:** `LocalFingerprintDetector` (`src/detection/technology-engine.ts`)
- **Provenance:** Clean-room rules authored for RebuildWeb under MIT; no Wappalyzer or WhatWeb rules copied.
- **Test Fixture Set:** Local HTTP fixtures for `Next.js + React + Tailwind + Vercel`, `React + Vite`, `Vue + Vite`, `Nuxt`, `WordPress + PHP`, and `Vanilla HTML/CSS/JS` in `tests/detection.test.ts`, `tests/reconstruction-and-api.test.ts`, and `tests/e2e-stacks.test.ts`.
- **Limitations:** Confidence scores are weighted rule sums, not statistically calibrated probabilities. Large-scale precision/recall benchmarking against diverse live sites is planned.
