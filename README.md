<div align="center">

# Aletheia Engine

**Autonomous Knowledge Discovery & Trusted AI Publishing Infrastructure**

Autonomy × Trust × Economics

[简体中文](README.zh-CN.md) · [Architecture](docs/architecture.md) · [Benchmark protocol](docs/benchmarks.md)

</div>

How can AI continuously, autonomously, reliably and economically discover and publish knowledge?

Born from an independent philosophy and psychoanalysis reading platform, Aletheia explores a complete knowledge supply chain: autonomous discovery of external knowledge, academic resource screening, rights verification, multi-model review, cross-language translation and automated publication.

## Six-layer engineering architecture

| Layer | Production architecture | Implementation status |
|---|---|---|
| Discovery | Scheduled source discovery, candidate screening, deduplication, full-text extraction | Autonomous collection workflow implemented |
| Intelligence | Multi-stage editorial review, translation and independent fidelity review across model providers | Multi-stage model collaboration implemented |
| Governance | Rights verification, full-text/digest/metadata routing, audience isolation, fail-closed publication | Rule-driven governance implemented |
| Integrity | Ordered unit IDs, citations, footnotes, terminology and evidence-grounded arbitration | Multi-layer integrity checks implemented |
| Economics | Integer micro-unit accounting, budget reservations, release, quotas and provider circuit breakers | Fine-grained resource governance implemented |
| Operations | Stage diagnostics, scheduled jobs, provider health and human intervention | Automated operations mechanisms implemented |

The production design uses DeepSeek, Groq and Cloudflare Workers AI alongside Workers, Pages, D1 and scheduled execution. The public repository is a curated source release: production adapters, persistent orchestration and private deployment are separate.

## Knowledge lifecycle

```mermaid
flowchart TD
 A[External knowledge sources] --> B[Autonomous discovery and screening]
 B --> C{Rights verification}
 C -->|Eligible| D[Structured full text]
 C -->|Restricted| E[Digest or metadata]
 D --> F[Editorial review]
 F --> G[Translation]
 G --> H[Independent fidelity review]
 H --> I{Deterministic publication gates}
 I -->|Pass| J[Publish]
 I -->|Hold| K[Human review]
 L[Budget and provider health] -.-> B
 L -.-> F
 L -.-> G
 L -.-> H
```

## Efficiency by design

Scheduled discovery, edge execution, staged filtering, budget-aware scheduling and failure isolation are designed to reduce redundant processing and unnecessary model calls. Public-release performance will be quantified through reproducible benchmarks.

## Core design

**Autonomous knowledge discovery**: continuously discover external academic resources and route candidates through topic screening, deduplication, full-text retrieval and rights verification.

**Multi-model collaboration**: separate editorial judgment, translation and independent review, assigning explicit responsibilities to each model.

**Deterministic governance**: models propose judgments; independent rules determine publication eligibility. Unknown rights or failed checks lead to restricted routes or human review.

**Semantic fidelity**: validate paragraph units, citations and footnotes; semantic arbitration requires evidence traceable to the source.

**Economic governance**: manage budgets in integer micro-units, combining reservations, releases, quotas and failure isolation to support sustained automation.

**Operational observability**: support human intervention through stage status, reason classification and model health.

## Quick start

Node.js 20+, zero runtime dependencies, no API key required.

```sh
git clone https://github.com/2wt5yy6bwj-gif/aletheia-engine.git
cd aletheia-engine
npm test
npm run demo
```

The offline example uses synthetic content and illustrative pricing; it neither calls models nor publishes online.

[Operations dashboard concept](examples/operations.html) — download and open locally; illustrative data.

## Explore the implementation

- [Translation integrity](src/translation.mjs)
- [Database metering](src/database-meter.mjs)
- [Reference policy](src/reference-policy.mjs)
- [Diagnostics](src/diagnostics.mjs)

## Contribute

[Contribution guide](CONTRIBUTING.md) · [MIT license](LICENSE)

If these engineering patterns are useful for your own AI knowledge infrastructure, consider starring the project.
