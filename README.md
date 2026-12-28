# Aletheia Engine

**Autonomous Knowledge Discovery & Trusted AI Publishing Infrastructure**

Autonomy × Trust × Economics

[简体中文](README.zh-CN.md)

## Production engine

Aletheia began as the publishing infrastructure for an independent philosophy and psychoanalysis reading platform. The engine includes persistent discovery and deduplication, source-bound JATS parsing, rights and audience routing, editorial review, translation and fidelity review, and deterministic publication.

The release candidate includes the production Pages and Collector modules, D1 migrations and automated tests. Its standalone wiring uses fresh data and account-specific configuration supplied by the deployer. The original v0.1.0 reference components remain available under `src/`.

## Architecture

```mermaid
flowchart LR
  D[Discovery / 发现] --> S[Source and rights / 来源与授权]
  S --> R[Editorial review / 编辑主审]
  R --> F[Translation and fidelity / 翻译与保真]
  F --> P[Publication gate / 出版闸门]
  P --> L[Public collection / 公开馆藏]
  P --> H[Hold for review / 暂存复核]
  B[(Budget, task state and operations / 预算、任务与运营)] --- R
  B --- F
```

[Architecture and dependencies](docs/architecture.md) · [Migration inventory](docs/migration.csv) · [API reference](docs/api.md)

## Run locally

```sh
npm ci
npm test
npm run demo:engine
npm run test:integration
```

The no-key demo runs existing workflow tests with simulated model responses. Local Mode supports your own model credentials. Production Mode uses Pages, Workers, D1 and Cron, with collection, paid execution and publication initially paused. [Deployment guide](docs/deployment.md)

## Performance and reproduction

Run `npm run benchmark` to generate result summaries and raw CSV data for discovery, rights verification, deterministic fidelity, costs, circuits and legacy end-to-end publication. Results use synthetic cases and controls. [Benchmark protocol and limits](docs/benchmarks.md)

## Contribute

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE) · [Third-party notices](THIRD-PARTY-NOTICES.md)
