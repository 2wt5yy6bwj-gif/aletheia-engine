# Architecture

## Separation of concerns

- Discovery finds candidates; it does not grant publication rights.
- Rights classification selects full-text, digest or metadata routes.
- Editorial review evaluates content; publication is a separate deterministic decision.
- Translation integrity checks footnotes, references, unit IDs and evidence-grounded semantic arbitration.
- Resource policy bounds database activity and estimates model usage independently of editorial decisions.
- Operations views reconcile stage reasons, provider health and manual review.

## Included versus described

| Layer | Included code | Full platform concept |
|---|---|---|
| Translation | Original extracted validators | Multi-provider translation and independent review |
| Database | Original extracted meter | Shared ledger and scheduled quotas |
| Policy | Illustrative standalone rules | Persistent rights, audience and publication records |
| Reliability | Illustrative state transition | Model routing, durable circuit breaker and retry orchestration |
| Operations | Synthetic demo output | Owner-only monitoring dashboard |

The meter relies on D1-compatible result metadata and stops subsequent measured requests at the configured threshold; a single request can cross that threshold. The reference policy expects trusted verification results from upstream services. It is not a license verifier or authentication layer by itself.

No production identifiers, endpoints, database snapshots, private moderation data, or deployment settings are included.


## Six-layer engineering model

| Layer | Responsibilities | Boundary |
|---|---|---|
| Discovery | Scheduled external source discovery, topic screening, candidate deduplication and extraction | Produces candidates, never publication authority |
| Intelligence | Editorial review, translation, independent review, evidence arbitration | Model verdicts are proposals |
| Governance | Rights classification, audience isolation and deterministic gates | Unknown or failed checks hold or restrict content |
| Integrity | Ordered unit IDs, references, footnotes and terminology review | Preserve traceability to source |
| Economics | Integer micro-unit accounting, reservations, releases, quotas and circuit breakers | Explicit budget limits |
| Operations | Stage reasons, provider health, scheduling and operator intervention | Auditable decisions and manual control |

The production architecture uses DeepSeek, Groq and Cloudflare Workers AI with Workers, Pages, D1 and scheduled execution. These integrations are described rather than distributed as runnable production services.

## Discovery lifecycle

Source discovery → candidate screening → deduplication → rights verification → full-text extraction → editorial review → translation → fidelity review → publication gate.

Restricted sources follow digest or metadata routes according to verified rights. Extraction failures and ambiguous evidence require explicit diagnostic reasons. The proposed Collector SDK will expose this lifecycle through offline fixtures and configurable source adapters.

## Evolution

See [roadmap](../ROADMAP.md) for proposed milestones and [benchmark protocol](benchmarks.md) for reproducible evaluation criteria.
