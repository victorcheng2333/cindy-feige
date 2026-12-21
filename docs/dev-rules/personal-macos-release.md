# 本 fork 的 macOS Release

本入口仅向 `victorcheng2333/cindy-feige` 发布中国大陆版 macOS 个人包，固定包含
arm64（Apple Silicon）和 x64（Intel）。使用本机 Developer ID Application:
Tools UG (KQY8A3BNVG) 签名，不做 Apple 公证；应用保持 0.0.0，不参与自动更新。
它不调用 OSS/CDN 发布入口，不修改自动更新配置，不发布其他平台或国际版。

## 使用

在 macOS 上准备 Xcode、项目依赖、可用签名证书，以及 GitHub Git 推送权限。`gh` 里需要
登录 fork 所有者 `victorcheng2333`，但不必是活跃账号：脚本只对自己的 GitHub 调用使用该
账号的 token，并在构建和推标签之前确认它对 fork 有写权限。`origin` 必须指向本 fork。运行：

```bash
node scripts/release-personal-macos.mjs --tag auto
```

或显式指定标签：

```bash
node scripts/release-personal-macos.mjs --tag personal-cn-2026-12-21-3
```

脚本会自动：
1. 优先选用仓库内 `tmp/official-node/node-v22.*` 官方 Node 22 与 12 GiB 堆上限，规避 Node 版本不兼容与 OOM。
2. 默认检查工作区干净（避免把未提交半成品混入标签；确需带脏工作区打包时显式加 `--allow-dirty`）。
3. 按 arm64、x64 依次调用 `pnpm package -- --region cn --arch <架构>`，复用 `signMacAppWithIdentity` 逐层签名并重新压缩为 Developer ID ZIP，随后解压验签并核对 SHA256。
4. 自动对比上一版 `personal-cn-*` 标签（可用 `--since <ref>` 覆盖，也可用 `--highlights <file>` 置顶手写亮点），生成包含 **✨ 新增功能 / 🐛 问题修复 / 🔄 同步上游 / 📦 下载与校验** 及变更对比链接的 `release-notes.md`。
5. 推送标签、发布 GitHub 预发布 Release，并逐个比对远端附件的大小和 SHA256 digest。

常用参数：

```bash
# 仅预览生成的 Release Notes（不构建不发布）
node scripts/release-personal-macos.mjs --tag auto --notes-only

# 仅本地构建、签名与验证，不访问 GitHub
node scripts/release-personal-macos.mjs --tag auto --prepare-only

# 复用已生成的双架构签名包和元数据，重新核验后发布
node scripts/release-personal-macos.mjs --tag auto --reuse-artifacts
```

## 产物与 Git 边界

- 包和签名元数据：`apps/desktop/release/artifacts/cn/unversioned/darwin-<arch>/`。
- 发布说明和 SHA256SUMS.txt：上述 `unversioned/<tag>/`。
- 只向 origin 推送指向包内源码提交的 Release 标签，不推进 main，也不自动提交源码。
- 以 `--repo victorcheng2333/cindy-feige` 显式指定每次 GitHub 操作，避免 `gh` 对 fork
  默认选中 upstream。附件只包含两个签名 ZIP、签名元数据与校验文件。
- 上传结束后比对 GitHub 返回的每个附件的大小与 SHA256 digest。
- 不替换已有标签或 Release。上传中断可能留下标签和草稿；先在本 fork 检查它们，
  按需用 `gh release upload --repo victorcheng2333/cindy-feige <tag> <文件>` 补传并
  核对附件，再发布草稿；也可以使用 `--tag auto` 重试，不自动删除既有内容。

个人打包的验证边界沿用 [desktop-development.md](desktop-development.md)：基础入口保留
依赖、资源及数据库迁移完整性校验，跳过启动冒烟；此脚本额外做签名和发布附件校验。
它不会代替单测、类型检查或实机安装验收，也不要求 Apple 公证凭据。
