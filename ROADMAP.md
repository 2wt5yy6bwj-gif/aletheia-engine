# Roadmap

Autonomy × Trust × Economics. Versions below are proposed milestones, not released features.

| Milestone | Deliverables | Acceptance criteria |
|---|---|---|
| v0.2 Foundation | Collector SDK, workflow runner, policy interface, provider adapters, playground | Offline end-to-end fixture; explicit rights routing; CI tests |
| v0.3 Adaptive Intelligence | Cost-aware routing, provider health, fallback, quality scoring | Reproducible routing and failure-injection tests |
| v0.4 Knowledge Network | Source scoring, semantic deduplication, citation relationships, update detection | Measured discovery precision and duplicate rate |
| v0.5 Self-observing Infrastructure | Diagnostics, replay, recovery, budget forecasting | Auditable recovery with bounded retries and operator controls |
| v1.0 Knowledge Engine | Stable modular APIs, integration guides, deployment examples | Versioned interfaces and documented compatibility |

Proposed modules: collector, orchestrator, governance, fidelity, economics, observability, playground.

Every release must preserve rights checks, audience isolation, fail-closed publication gates and explicit budget ceilings. Production secrets and private data stay outside the public repository.

See [benchmark protocol](docs/benchmarks.md).