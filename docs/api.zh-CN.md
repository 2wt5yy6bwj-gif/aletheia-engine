# API 参考

Pages Worker 提供 JSON 和 HTML。所有者写入使用同源 JSON POST 和由 `POST /api/login` 签发的会话。生产环境中的所有者登录与 Studio 还需要 Cloudflare Access 应用断言。本地文档和测试在 localhost 显式启用 `ENV=local` 开发分支。

| 方法和路径 | 访问要求 | 用途 |
| --- | --- | --- |
| `GET /api/content/catalog?size=20` | 公开 | 浏览已发布条目，可使用 `module` 筛选与分页游标。 |
| `GET /reading/:id` | 按策略公开 | 在受众策略约束下渲染已发布的阅读页。 |
| `POST /api/login` | Access 和所有者密码 | 提交包含 `password` 的 JSON，返回所有者会话 Cookie。 |
| `GET /api/studio/library/diagnostics` | 所有者与 Access | 获取运营摘要。 |
| `GET /api/studio/library/publication-monitor` | 所有者与 Access | 查看出版队列和可用遥测。 |
| `GET /api/studio/library/publication-task?id=…` | 所有者与 Access | 查看一个处理任务。 |
| `POST /api/studio/library/curation-on`、`curation-off` | 所有者与 Access | 开启或暂停采集，请求体为 `{}`。 |
| `POST /api/studio/library/auto-on`、`auto-off` | 所有者与 Access | 调整独立出版策略，请求体为 `{}`。 |
| `POST /api/studio/library/auto-sweep` | 所有者与 Access | 用当前规则检查待出版草稿，请求体为 `{}`。 |
| `GET /internal/batch/status` | 独立 Bearer 凭据 | 通过显式主机名和服务绑定访问可选历史批处理服务。 |
| `POST /internal/batch/{start,step,retry,stop}` | 独立 Bearer 凭据 | 调度历史翻译批处理。 |

`401` 或 `403` 表示身份验证或授权失败，`409` 表示缺少迁移或版本冲突，`503` 可能表示运行绑定或配额不可用。诊断响应包含私密运营数据。
