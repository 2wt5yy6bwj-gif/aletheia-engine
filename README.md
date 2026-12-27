<div align="center">

# Aletheia Engine

**AI publishing, with editorial accountability built in.**

Rights-aware content intake · multi-stage editorial review · translation fidelity · cost control

[简体中文](README.zh-CN.md) · [Architecture](docs/architecture.md) · [Run the example](#quick-start)

</div>

[Operations dashboard concept](examples/operations.html) · download or open locally in a browser.

Illustrative data; the production dashboard is not included.

## Why Aletheia?

Generating text is easy. Publishing trustworthy material is harder.

Aletheia began as an independent philosophy and psychoanalysis reading platform. Its editorial infrastructure treats AI output as a proposal, then checks rights, structure, translation fidelity and publication authority separately.

This repository shares selected implementation components and a standalone reference policy inspired by that system. The live platform, production credentials and private data remain separate.

## The core ideas

| Concern | Design |
| --- | --- |
| Copyright and provenance | Route verified eligible works to full text; route restricted sources to digest or metadata. |
| Multi-stage review | Keep model decisions separate from publication authorization. |
| Translation fidelity | Validate ordered unit IDs, preserved references and footnotes; require grounded evidence for arbitration. |
| Budget-aware execution | Track usage in integer micro-units and separately meter database reads and statements. |
| Provider resilience | Isolate transient model failures and suspend failing routes; keep explicit operator controls. |
| Operations visibility | Separate stages, reasons and provider health for human intervention. |

```mermaid
flowchart TD
    A[Content discovery] --> B{Rights and source verification}
    B -->|Verified eligible| C[Full text extraction]
    B -->|Digest-only| D[Editorial digest]
    B -->|Unknown| E[Metadata only]
    C --> F[Editorial review]
    F --> G[Translation]
    G --> H[Independent fidelity review]
    H --> I{Deterministic publication gates}
    I -->|Pass| J[Publish]
    I -->|Hold| K[Human review]
    L[Budget and provider health] -. controls .-> F
    L -. controls .-> G
    L -. controls .-> H
```

## Quick start

Requires Node.js 20+. Zero runtime dependencies; no API key required.

```sh
git clone https://github.com/2wt5yy6bwj-gif/aletheia-engine.git
cd aletheia-engine
npm test
npm run demo
```

The example uses synthetic content and illustrative pricing. It demonstrates the workflow decisions without calling models or publishing online.

## Explore the code

- [Translation integrity](src/translation.mjs): extracted validators, semantic verdict shape and evidence-grounded arbitration.
- [Database metering](src/database-meter.mjs): extracted D1-compatible collector instrumentation.
- [Reference policy](src/reference-policy.mjs): standalone examples for content routing, fail-closed gates, cost estimates and circuit-breaker state.
- [Diagnostics](src/diagnostics.mjs): extracted reason classification for operator action.
- [Architecture](docs/architecture.md): how these patterns fit into the larger editorial infrastructure.

## Project scope

This is a curated source release, not a packaged copy of the private Aletheia website or its deployment. Independent model adapters, persistent job orchestration and the production operations dashboard are described as architecture, not shipped as working services in this edition.

## License

[MIT](LICENSE)

## Contribute

Ideas, focused improvements, and reproducible issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

If you find these patterns useful for your own editorial or knowledge infrastructure, consider starring the repository.
