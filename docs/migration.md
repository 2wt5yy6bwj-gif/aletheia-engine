# Migration boundary

Production source anchor: `913f1f614af0ca76821b6d089827fde017f7190f`.

[migration.csv](migration.csv) maps transferred production files and records original checksums. See the [architecture](architecture.md) for runtime dependencies. The Collector uses the original production bundle composition. The standalone Pages builder supplies a generic shell and empty collection seeds while retaining the production route and library implementations. The private site's static design and non-publishing services were not carried into the engine candidate.

Adaptations cover deployment host configuration, the lower configurable Pro ceiling, local regression-test topology, synthetic test data and standalone build assets. Production Git history, deployment bindings, site-specific authentication settings, production records and publishing content were excluded from the candidate.
