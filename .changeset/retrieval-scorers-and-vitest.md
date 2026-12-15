---
"loopzero-sdk": minor
---

Score retrieval and summaries, and check evals from vitest. `Scorers.contextRecall` and `Scorers.contextPrecision` judge what retrieval returned against a reference answer, and `Scorers.summarization` takes the lower of faithfulness and coverage. The new entry `loopzero-sdk/eval/vitest` has the matchers `toMeetEvalThresholds` and `toScoreAtLeast`, and an `EvalReporter` that prints every score they saw.
