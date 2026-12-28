# API reference

The Pages Worker serves JSON and HTML. Owner writes use a same-origin JSON POST and a session issued by `POST /api/login`. In production, owner login and Studio additionally require a Cloudflare Access application assertion. For local documentation and tests, localhost uses the explicit `ENV=local` development branch.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /api/content/catalog?size=20` | Public | Browse published entries. Optional `module` filter and pagination cursor. |
| `GET /reading/:id` | Public conditional | Render a live reading page subject to audience policy. |
| `POST /api/login` | Access, then owner password | JSON with `password`. Returns owner session cookie. |
| `GET /api/studio/library/diagnostics` | Owner and Access | Produce an operational summary. |
| `GET /api/studio/library/publication-monitor` | Owner and Access | Inspect the publication queue and available telemetry. |
| `GET /api/studio/library/publication-task?id=…` | Owner and Access | Inspect one processing task. |
| `POST /api/studio/library/curation-on`, `curation-off` | Owner and Access | Enable or pause collection. Submit `{}`. |
| `POST /api/studio/library/auto-on`, `auto-off` | Owner and Access | Toggle the separate publication policy. Submit `{}`. |
| `POST /api/studio/library/auto-sweep` | Owner and Access | Sweep pending drafts through the current rules. Submit `{}`. |
| `GET /internal/batch/status` | Dedicated bearer credential | Optional legacy batch service through explicit host and service binding. |
| `POST /internal/batch/{start,step,retry,stop}` | Dedicated bearer credential | Operate the legacy translation batch. |

`401` or `403` indicates authentication or authorization failure, `409` indicates a missing migration or revision conflict, and `503` can indicate unavailable bindings or quota limits. Diagnostic responses must be treated as private operational data.
