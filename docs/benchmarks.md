# Benchmark protocol

Status: proposed protocol; no measured benchmark results are claimed.

Run existing checks with Node.js 20+: npm test and npm run demo. Record commit SHA, Node version, hardware, provider/model versions, fixture hash, concurrency and pricing date.

| Dimension | Baseline | Comparison | Metrics |
|---|---|---|---|
| Discovery | Fixed keyword retrieval | Topic-aware filtering | Precision, recall, duplicates, fetch failures |
| Rights | Trusted labeled fixtures | Policy routing | False full-text approvals, false holds |
| Fidelity | Single-pass translation | Independent review | Missing units, citations, footnotes, semantic errors |
| Economics | Unbounded fixture scheduler | Budget-aware scheduler | Cost per accepted item, reservations released, overspend |
| Reliability | No fallback | Bounded retry and circuit breaker | Completion rate, p95 latency, recovery time |
| Database | Unmetered fixture | D1-compatible meter | Reads, statements, threshold crossings |

Use identical inputs and report sample size, raw counts, median and p95 where applicable. Include unknown licenses, truncated titles, missing abstracts, malformed documents, provider failures and exhausted budgets. Use synthetic or appropriately licensed fixtures; keep private records out of reports. Report simulated and live-model runs separately. A database request may cross a metering threshold before subsequent requests are stopped.

Publish reproducible commands, raw results and limitations alongside each future benchmark.