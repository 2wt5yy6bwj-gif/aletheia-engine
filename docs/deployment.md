# Deployment

## Demo mode

Use Node.js 24 or later. The demo uses original synthetic test records and simulated model responses. It exercises existing discovery, JATS parsing, the rights gate, and a separate classical-text translation, independent fidelity and automatic-publication scenario. It runs in memory and opens no model connections.

```sh
npm ci
npm run demo:engine
npm test
npm run test:integration
```

## Local mode

Build the Pages worker and Collector, then apply the schema to local D1.

```sh
npm run build
npx wrangler d1 migrations apply DB --local
cp .env.example .dev.vars
npx wrangler pages dev dist --ip 127.0.0.1
```

Set `OWNER_PASSWORD` and a locally generated 32-byte hexadecimal `AUDIT_KEY` in `.dev.vars` before using Studio. The development authentication branch requires both `ENV=local` and a loopback host. Open the URL printed by Wrangler and use `/owner-login` followed by `/studio/library`. The monitored endpoints are listed in the [API reference](api.md).

Set local provider keys in `.dev.vars` and enable only the relevant pipeline controls when intentionally testing paid or free provider adapters. Without provider credentials and opt-in the process can build, initialize D1, and exercise all offline tests. A disposable test database is created by `npm run test:integration`. A dry run validates the Collector bundle without creating resources.

```sh
npx wrangler deploy --config wrangler.collector.json --dry-run --outdir dist-collector/check
```

## Production mode

1. Create independent Cloudflare Pages, Worker and D1 resources under your account. Use separate resource names and D1 IDs for preview.
2. Set the Pages and Collector project names in their respective Wrangler files. Replace the example D1 UUID in each. Point both `DB` bindings to the same core database for a given environment. Apply core migrations with `npx wrangler d1 migrations apply YOUR_CORE_DB --remote --config wrangler.json`.
3. Protect `/owner-login`, `/api/login`, `/studio*` and `/api/studio*` with Cloudflare Access. Set `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OWNER_PASSWORD` and `AUDIT_KEY` through the corresponding project secret settings. Omit the local development variable from deployed environments.
4. If using a separate task DB, bind `TASK_DB` on both workers, set its `migrations_dir` to `deploy/pages/task-migrations`, and apply that chain. Enable `AI_TASK_CONTROL_DB` and, if required, `AI_TASK_LEGACY_DB` only after testing the transition. `task-cutover/` contains maintenance operations for a deliberate cutover or rollback. Keep these files outside automatic migration chains.
5. If sharing a budget across environments, bind the same authoritative ledger as `BUDGET_DB` on participating workers and enable `AI_SHARED_BUDGET`. Apply the core migration chain to the authoritative ledger. Confirm the preview legacy-write fence before admitting any concurrent preview work. Keep the optional batch service disabled until its hostname, service binding and dedicated token are configured.
6. Deploy Pages with `npx wrangler pages deploy dist --project-name YOUR_PAGES_PROJECT` and the Collector with `npx wrangler deploy --config wrangler.collector.json`. Verify authentication and default pause states before adding provider secrets, an `AI` binding or Cron triggers.
7. To activate collection, configure a Collector profile, add an explicit schedule, enable `AI_COLLECTOR_ENABLED` and use Studio to enable curation. Provider verification flags must reflect your actual account setup. To activate unattended publication, enable the separate Studio publication policy. V2 also requires `AI_V2_PUBLISH=true` when paid execution is verified. Digest publication has its own opt-in.

The hard ledger trigger defaults to **30,000,000 micro-CNY**. `AI_V2_ACCEPTANCE_LEDGER_CEILING_MICRO` can lower the limit for participating V2 calls. The Pro ceiling defaults to **15,000,000 micro-CNY** and `AI_V2_PRO_CEILING_MICRO` lowers it for participating workers, including zero to stop Pro. Set the same values on all workers that share the ledger. The D1 trigger remains the upper bound. For an independently enforceable lower hard cap across deployments, update ledger policy through a reviewed migration and reconcile all participating readers before enabling paid jobs.

[Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [中文部署指南](deployment.zh-CN.md)
