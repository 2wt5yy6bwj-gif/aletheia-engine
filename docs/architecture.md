# Architecture

The production engine uses two Cloudflare entry points. Pages serves public articles and access-controlled editorial operations. The Collector Worker uses Cron Triggers to run the same publishing rules with bounded database reads and provider calls.

```mermaid
flowchart LR
  A[Scheduled discovery] --> B[Normalize DOI and deduplicate]
  B --> C[Resolve source and parse full text]
  B --> D[Metadata-only candidate]
  C --> E[Rights and audience policy]
  E --> F[Multi-model editorial review]
  E --> G[Digest or private holding]
  F --> H[Translation and independently checked fidelity]
  H --> I[Deterministic publication gate]
  I --> J[Public collection]
  I --> G
  K[(Core D1)] <--> B
  K <--> I
  L[(Task D1)] <--> F
  L <--> H
  M[(Shared budget ledger)] <--> F
  M <--> H
  K --> N[Owner operations]
  L --> N
  M --> N
```

| Module | Source | Dependencies and controls |
| --- | --- | --- |
| Discovery and deduplication | `deploy/pages/discovery.js` | Crossref, OpenAlex, Europe PMC, fixed publisher catalogs and separately configured active discovery. Normalized DOI, persisted cursors and candidate states. |
| Full text, metadata and apparatus | `curation.js`, `public-domain.js`, `vendor/saxes.js` | Source-bound JATS and public-domain editions, citations, notes, supported table audit, separate holding for uncertain media and rights. |
| Model collaboration and fidelity | `curation.js`, `auto-publication.js`, `quality.js` | DeepSeek, Gemini, Groq and Workers AI adapters. Ordered units, source-evidence checks, independent review and bounded repairs. |
| Rights, audience and publication | `library.js`, `quality.js`, `auto-publication.js` | Core D1, verified source and license, audience classification, publication switch, revisions and deterministic acceptance. |
| Cost and resilience | `curation.js`, `auto-publication.js`, `collector-budget.js` | Integer micro-CNY ledger, atomic reservation, usage settlement, quota checks, provider circuits and D1 metering. Uncertain provider responses retain their reservations. |
| Scheduling and recovery | `build-library-cron.mjs`, `discovery.js`, `legacy-translation.js`, `legacy-batch-api.js` | Scheduler lease, persisted tasks, bounded retries, service binding and replay receipts. |
| Operations and access | `worker.js`, `club-security.js`, `club-migration.js`, `profile.js`, `admin-content.js`, `publication-monitor.js` | Cloudflare Access assertions and owner sessions. Private responses use no-store and editorial changes retain history. |

The core database owns catalog, revisions, policy and accounts. Task D1 can hold control records and translation jobs. The optional budget binding directs all participating workers to the same authoritative ledger. Apply the correct migration chain before changing bindings. The bootstrap database contains policy rows and source definitions. Study or member content is supplied by the deployer.

[Deployment](deployment.md) · [API](api.md) · [中文架构](architecture.zh-CN.md)
