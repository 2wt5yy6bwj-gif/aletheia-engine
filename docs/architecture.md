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
