# Cindy 客户端仓：Agent 入口

客户端 `apps/` 与共享 `packages/*` 见[仓库地图](docs/dev-rules/repo-map.md)。服务端另仓，勿跨仓改。推送、同步、打包、多机替换和猫猫见 [fork 维护约定](docs/dev-rules/fork-maintenance.md)。

## 产品方向

Cindy 是面向大众用户的开源 AI 助手，连接模型、工具与设备，在用户的文件与应用中完成工作。用户面前的每一分简单，都由产品在背后承担复杂。优先修复根因，热点优化保留实测收益，低频修复从简。产品、UI 与架构取舍以[产品原则](docs/product-rules/core-product-principles.md)、[设计规范](docs/design-rules/DESIGN.md)、[架构原则](docs/dev-rules/architecture-invariants.md)与[开发工作流](docs/dev-rules/development-workflow.md)为准。

## 自动化门禁

- 提交前按改动选跑 `pnpm check:*`：`engineering-guards`、`test-hygiene`、`host-channels`、`design-inventory`、`i18n`、`i18n-glossary`、`brand-terminology`；改数据库加 `pnpm --filter desktop db:validate`
- 改路径前查规则：`pnpm rules:for <路径…>`（[规则索引](docs/dev-rules/rule-index.md)）
- 定向验证与类型检查：`pnpm test:unit:related`、`pnpm --filter <包名> typecheck`、`pnpm check:dev-docs`

## 安全红线与协作边界

- 调查或改动前先 fetch 对齐 `origin/main`，查 `git status`，先读代码与测试。
- 凭证、令牌、授权文件与私钥严禁写入仓库或日志。错误处理与日志见[通用工程规范](docs/dev-rules/engineering-conventions.md)。
- 未经用户明确授权，不删除数据、覆盖改动、push、发布或合并。
- 改高风险面先说明或确认：系统提示词、`cindy-updater`/下载器、跨端 wire 协议、SQLite schema/migration、存量插件兼容（升级免操作照旧可用，漏迁移 = P0）、Pi 原生非退化、日志脱敏白名单。
- 源码与测试靠命名自证，注释仅留机器/CI 指令。
- 全仓禁「主人」「主仆」「仆人」及 `master`/`your owner`，直呼姓名或用 `user`/用户。
- 获准推送时默认推到 `origin/main`。每次提交须 DCO（`git commit -s`）。如实报告未验证项和既有失败，禁止以 skip 或弱化断言制造通过。
