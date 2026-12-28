# 部署

## Demo 模式

使用 Node.js 24 或更高版本。Demo 使用原创合成记录和模拟模型响应，运行已有的发现、JATS 解析和版权闸门，以及单独的原典翻译、独立保真复核和自动出版用例。测试在内存中运行，无需连接模型服务。

```sh
npm ci
npm run demo:engine
npm test
npm run test:integration
```

## Local 模式

构建 Pages Worker 和 Collector，然后将 Schema 迁移到本地 D1。

```sh
npm run build
npx wrangler d1 migrations apply DB --local
cp .env.example .dev.vars
npx wrangler pages dev dist --ip 127.0.0.1
```

使用 Studio 前，在 `.dev.vars` 设置 `OWNER_PASSWORD` 和本地生成的 32 字节十六进制 `AUDIT_KEY`。本地认证分支须同时满足 `ENV=local` 和回环地址。打开 Wrangler 给出的地址，经 `/owner-login` 登录后访问 `/studio/library`。[API 参考](api.zh-CN.md)列出了诊断端点。

在明确要测试供应商时，再在 `.dev.vars` 写入自己的密钥并开启对应流程。默认可构建、初始化 D1 并完成离线测试。`npm run test:integration` 创建一次性测试数据库。Collector 可通过下列命令验证打包。

```sh
npx wrangler deploy --config wrangler.collector.json --dry-run --outdir dist-collector/check
```

## Production 模式

1. 在自己的 Cloudflare 账户下建立独立的 Pages、Worker 和 D1 资源。为预览环境分配独立资源名和 D1 ID。
2. 在两个 Wrangler 配置文件中填写自己的项目名和 D1 UUID。相同环境的 Pages 和 Collector 应当指向同一个核心 `DB`。执行 `npx wrangler d1 migrations apply YOUR_CORE_DB --remote --config wrangler.json` 应用核心迁移。
3. 用 Cloudflare Access 保护 `/owner-login`、`/api/login`、`/studio*` 和 `/api/studio*`。通过项目密钥设置写入 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`OWNER_PASSWORD` 和 `AUDIT_KEY`。部署环境应省略本地开发变量。
4. 如使用独立任务库，在两个 Worker 绑定 `TASK_DB`，将其 `migrations_dir` 指向 `deploy/pages/task-migrations` 并执行对应迁移。验收切换后，再开启 `AI_TASK_CONTROL_DB` 及需要的 `AI_TASK_LEGACY_DB`。`task-cutover/` 属于人工切换和回滚操作，应保存在自动迁移链之外。
5. 如需跨环境共享预算，参与 Worker 使用同一个权威账本作为 `BUDGET_DB`，并开启 `AI_SHARED_BUDGET`。为权威账本应用核心迁移，并在接受并发预览任务前核实历史预览写入限制。配置主机名、服务绑定和专用令牌后，再启用可选的历史批处理服务。
6. 用 `npx wrangler pages deploy dist --project-name YOUR_PAGES_PROJECT` 部署 Pages，用 `npx wrangler deploy --config wrangler.collector.json` 部署 Collector。先验证认证和默认暂停状态，再添加模型密钥、`AI` 绑定或 Cron。
7. 启用采集时，先配置 Collector 档位和 Cron，再开启 `AI_COLLECTOR_ENABLED` 并在 Studio 开启策展。供应商验证开关应以实际账户配置为准。自动出版有独立的 Studio 策略，V2 还要求验证付费执行并开启 `AI_V2_PUBLISH=true`。导读出版使用单独的开关。

账本硬上限默认为 **30,000,000 微元**。`AI_V2_ACCEPTANCE_LEDGER_CEILING_MICRO` 可为参与的 V2 调用降低上限。Pro 保护线默认 **15,000,000 微元**，可通过 `AI_V2_PRO_CEILING_MICRO` 下调，设为零可停止 Pro。共享账本的 Worker 应采用同一组数值。数据库触发器仍负责强制执行上限。如需在独立部署中统一执行更低的硬上限，应通过评审过的账本迁移调整策略，并确认所有账本使用方一致后再启用付费任务。

[Cloudflare D1 迁移](https://developers.cloudflare.com/d1/reference/migrations/) · [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [English deployment guide](deployment.md)
