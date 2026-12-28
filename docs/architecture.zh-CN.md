# 架构

生产引擎使用两个 Cloudflare 入口。Pages 提供公开阅读和受访问控制的编辑后台。Collector Worker 通过 Cron Triggers 执行同一套出版规则，并对数据库读取和模型调用设限。

```mermaid
flowchart LR
  A[定时发现] --> B[DOI 归一化及去重]
  B --> C[解析来源与全文]
  B --> D[仅元数据候选]
  C --> E[授权与受众策略]
  E --> F[多模型编辑审核]
  E --> G[导读或私密暂存]
  F --> H[翻译及独立保真复核]
  H --> I[确定性出版闸门]
  I --> J[公开馆藏]
  I --> G
  K[(核心 D1)] <--> B
  K <--> I
  L[(任务 D1)] <--> F
  L <--> H
  M[(共享预算账本)] <--> F
  M <--> H
  K --> N[所有者运营后台]
  L --> N
  M --> N
```

| 模块 | 源码 | 依赖与控制 |
| --- | --- | --- |
| 发现与去重 | `deploy/pages/discovery.js` | Crossref、OpenAlex、Europe PMC、固定出版方目录和单独配置的主动发现。包括 DOI 归一化、持久化游标和候选状态。 |
| 全文、元数据与附属材料 | `curation.js`、`public-domain.js`、`vendor/saxes.js` | 来源绑定的 JATS 与公版版本处理，保留引文、脚注，审计支持的表格，并暂存媒体或授权有疑问的材料。 |
| 模型协同与保真 | `curation.js`、`auto-publication.js`、`quality.js` | DeepSeek、Gemini、Groq 和 Workers AI 适配器。有序翻译单元、原文证据核对、独立复核及受限修复。 |
| 版权、受众与出版 | `library.js`、`quality.js`、`auto-publication.js` | 核心 D1、来源及许可核验、受众分类、出版开关、修订记录和确定性准入。 |
| 成本与可靠性 | `curation.js`、`auto-publication.js`、`collector-budget.js` | 整数微元账本、原子预留、用量结算、配额检查、模型熔断与 D1 计量。供应商用量不明时保留预留。 |
| 调度与恢复 | `build-library-cron.mjs`、`discovery.js`、`legacy-translation.js`、`legacy-batch-api.js` | 调度租约、持久化任务、受限重试、服务绑定和重放回执。 |
| 运营与访问 | `worker.js`、`club-security.js`、`club-migration.js`、`profile.js`、`admin-content.js`、`publication-monitor.js` | Cloudflare Access 断言和所有者会话。私密响应使用 no-store，编辑变更保留历史。 |

核心库承载目录、修订、治理策略和账户。任务 D1 可承载控制记录及翻译任务。可选的预算绑定让参与流程的 Worker 共用权威账本。调整绑定前完成相应迁移链。初始化库包含策略及来源定义，由部署者提供馆藏与会员内容。

[部署](deployment.zh-CN.md) · [API](api.zh-CN.md) · [English architecture](architecture.md)
