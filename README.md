<div align="center">

# Aletheia Engine

**Autonomous Knowledge Discovery & Trusted AI Publishing Infrastructure**

Autonomy × Trust × Economics

[简体中文](README.zh-CN.md) · [Architecture](docs/architecture.md) · [Roadmap](ROADMAP.md) · [Benchmarks](docs/benchmarks.md)

</div>

How can AI continuously discover, evaluate, translate and publish knowledge under explicit rights, quality and resource constraints?

Born from an independent philosophy and psychoanalysis reading platform, Aletheia explores an auditable, operator-controlled knowledge supply chain: from scheduled discovery of external academic resources to deterministic publication decisions.

## Engineering foundations

| Layer | Production architecture | Production engineering capability |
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

## Why these patterns matter

Discovery creates candidates, not publication authority. Independent review separates model judgment from execution. Structural validation and grounded arbitration protect translation integrity. Budget accounting and failure isolation make sustained automation economically tractable.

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

## What's next

v0.2 Foundation: collector SDK and runnable workflow. v0.3 Adaptive Intelligence: model routing. v0.4 Knowledge Network: semantic discovery and relationships. v0.5 Self-observing Infrastructure: diagnostics and recovery. v1.0: modular knowledge engine.

See the [roadmap](ROADMAP.md) and [benchmark protocol](docs/benchmarks.md). These are planned milestones, not shipped capabilities.

## Contribute

[Contribution guide](CONTRIBUTING.md) · [MIT license](LICENSE)

If these engineering patterns are useful for your own AI knowledge infrastructure, consider starring the project.
