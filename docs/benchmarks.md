# Benchmark protocol

Run `npm ci` and `npm run benchmark` from a Git checkout. Individual commands are `npm run benchmark:discovery`, `benchmark:governance`, `benchmark:fidelity`, `benchmark:economics`, `benchmark:reliability` and `benchmark:e2e`. Each command writes a JSON summary and per-case CSV under `benchmarks/results/` with source commit, dirty state, runtime, timestamp, local latency and recorded provider spend.

| Group | Samples | Control | Production path |
| --- | ---: | --- | --- |
| Discovery | 1,000 | Title keywords | Deterministic metadata qualification and DOI normalization |
| Governance | 500 | Synthetic single-source rights verdict | JATS license, scope and identity evidence |
| Fidelity | 100 | Direct synthetic text and count-only validation | Ordered output and deterministic translation audit |
| Economics | 10,000 | Unbounded dispatch | Production provider request, atomic reservation and settlement |
| Reliability | 1,000 | Provider invoked without a circuit | Production error classification and circuit |
| End-to-end | 100 | Minimal serial simulated translation | Legacy scholarly discovery, source extraction, model response handling, adjudication and automatic publication |

The fixture code lives in `benchmarks/run.mjs`. Its generated article text, labels and measurements are original synthetic fixtures. Generated fixture records are available under [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/). Code follows the repository's MIT license.

## Reading the results

Each group measures the code stated above. Discovery and rights labels come from generated categories. Fidelity tests contain independently specified fixture references with injected citation, footnote, omission and semantic errors. The deterministic audit tests structural integrity. The separate classical Demo exercises independent fidelity and correction using simulated responses.

Economics uses integer micro-CNY calculated by the production rate table against synthetic provider usage, distinct from incurred cost. An uncertain charge remains reserved. Reliability reports deferred work separately from success. End-to-end reports local SQLite changes and page counts. These cannot be converted to billed D1 operations. No run uses external research data, live model inference or production traffic.

## Validation still required for production claims

Measure acceptance and novelty of autonomous discovery on separately labeled scholarly records. Verify the single-model rights baseline against the same licensed publications. Evaluate DeepSeek review, translation and independent semantics on licensed originals and independently scored translations. Test queue recovery on actual D1 interruption, repeated jobs and resource exhaustion. Record wall time and provider and D1 usage on the complete V2 workflow. Production and simulated metrics need independently attributable reports.
