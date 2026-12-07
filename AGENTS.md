# Cindy 客户端仓：Agent 入口

本仓负责 `apps/desktop`、`apps/mobile`、`apps/host`、`apps/cindy-headless`、`apps/remote-daemon` 与共享 `packages/*`（服务端在独立仓库，未要求勿跨仓改；模块与入口见 [repo-map.md](docs/dev-rules/repo-map.md)）。

## 本 fork 个人交付

默认个人使用，按[个人打包](docs/dev-rules/desktop-development.md#个人打包)交付大陆版，跨机先检连通性见[跨机传包](docs/dev-rules/desktop-development.md#跨机传包与替换macos)；「猫猫」指 [Mac 猫猫](apps/remote-mac-usage/README.md)，「iOS 猫猫」指 [iOS 猫猫](apps/remote-ios-usage/README.md)。

## 产品方向

Cindy 是面向大众用户的开源 AI 助手，连接模型、工具与设备，在用户的文件与应用中完成工作。用户面前的每一分简单，都由产品在背后承担复杂。产品、UI 与架构取舍以[产品原则](docs/product-rules/core-product-principles.md)、[设计规范](docs/design-rules/DESIGN.md)与[架构原则](docs/dev-rules/architecture-invariants.md)为准。

## 自动化门禁（以代码与 CI 为准）

- 工程与安全：`pnpm check:engineering-guards`
- 单测卫生：`pnpm check:test-hygiene`
- SQLite 迁移：`pnpm --filter desktop db:validate`
- Host 与设计：`pnpm check:host-channels`、`pnpm check:design-inventory`
- i18n 与术语：`pnpm check:i18n`、`pnpm check:i18n-glossary`、`pnpm check:brand-terminology`
- 领域规则：`pnpm rules:for <路径…>`（[rule-index.md](docs/dev-rules/rule-index.md)）
- 定向验证：`pnpm test:unit:related`、`pnpm --filter <包名> typecheck`、`pnpm check:dev-docs`

## 安全红线与协作边界

- 开始前先查 `git status`，不覆盖用户已有改动；先读代码与测试再动手。
- 凭证、令牌、授权文件与私钥严禁写入仓库或日志。
- 未经明确授权，不删除数据、覆盖改动、push、发布或合并。
- 触及系统提示词、`cindy-updater`/下载器、跨端 wire 协议、SQLite schema/migration、存量插件兼容（升级后必须照旧可用，漏迁移 = P0）、Pi 原生能力非退化、日志脱敏白名单前须先说明风险或确认。
- 全仓禁「主人」「主仆」「仆人」及 `master`/`your owner`；直呼姓名或用 `user`/用户（`check:brand-terminology` 拦 PR）。
- PR-first、commit 带 DCO（`git commit -s`），如实报告未验证项或既有失败，不靠 skip/弱化断言制造通过。
