# Aletheia Engine

**自主知识发现与可信 AI 出版基础设施**

Autonomy × Trust × Economics

[English](README.md)

## 生产引擎

Aletheia 起初为独立的哲学与精神分析阅读平台提供出版基础设施。引擎包含持久化的发现与去重、来源绑定的 JATS 解析、版权与受众分流、编辑审核、翻译和保真复核，以及确定性出版。

发布候选包含生产 Pages 和 Collector 模块、D1 迁移和自动化测试。独立运行使用空白数据和由部署者提供的账户配置。v0.1.0 的参考组件仍可通过 `src/` 使用。

## 架构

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

[架构与依赖](docs/architecture.zh-CN.md) · [迁移清单](docs/migration.csv) · [API 参考](docs/api.zh-CN.md)

## 本地运行

```sh
npm ci
npm test
npm run demo:engine
npm run test:integration
```

无密钥 Demo 使用模拟模型响应运行已有工作流测试。本地模式支持接入自有模型凭据。生产模式使用 Pages、Workers、D1 和 Cron，初始暂停采集、付费执行和自动出版。[部署指南](docs/deployment.zh-CN.md)

## 性能与复现

运行 `npm run benchmark` 可生成发现、版权核验、确定性保真、费用、熔断及历史链路端到端出版的摘要和原始 CSV。结果使用合成案例和对照组。[测试协议与局限](docs/benchmarks.zh-CN.md)

## 参与贡献

[贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [版本记录](CHANGELOG.md) · [MIT 许可证](LICENSE) · [第三方许可说明](THIRD-PARTY-NOTICES.md)
