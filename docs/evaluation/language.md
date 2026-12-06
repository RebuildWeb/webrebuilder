# Language Detection Evaluation

- **Detector:** `HeuristicLanguageDetector` (`src/detection/language-engine.ts`)
- **Test Fixture Set:** 10 target languages (`en`, `tr`, `de`, `fr`, `es`, `pt`, `ar` RTL, `ja`, `zh`, `ru`) + short uncertain text + subpath multilingual routes in `tests/detection.test.ts` and `tests/e2e-stacks.test.ts`.
- **Observed CI Result:** 10/10 fixture languages matched expected codes on the internal test set.
- **Limitations:** Not yet benchmarked on an external corpus; an optional `Lingua` (Apache-2.0) adapter is planned for short/mixed text accuracy.
