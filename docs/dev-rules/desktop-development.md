# Desktop 开发与验证

> **读取时机**：启动/重启/调试 Desktop 或修改 `ui:check` 工具之前
> **适用路径**：`scripts/restart-desktop-remote.mjs`、`scripts/desktop-dev-runner.mjs`、`scripts/dev-terminal.mjs`、`apps/desktop/scripts/ui-page/**`

- worktree 下改动不会热更到其他 checkout 启动的 dev 实例；需独立运行验证时用 `pnpm restart:desktop:remote -- --isolated=@worktree`（以 `DESKTOP_DEV_VERDICT=ready` 为准），Renderer UI 改动优先跑 `pnpm ui:check --changed --theme all`。
- macOS 上需要独立系统终端时，开发版和受监督个人版默认在已安装的 Ghostty 中复用窗口、新开命名标签页，不抢焦点。用 `CINDY_DEV_TERMINAL=auto|ghostty|terminal` 切换；自动模式只在标签页尚未创建时回退到 `Terminal.app`，避免重复启动。标签页由 `/bin/zsh` 执行启动脚本后退出，不依赖用户默认 shell，也不用会保留已退出标签页的 Ghostty surface `command` 模式。
- 清理旧实例的标签页时，只查询正在运行的 Ghostty 或 `Terminal.app`，按旧实例的精确 TTY 匹配；Ghostty 匹配并关闭后不再查询 `Terminal.app`。无法确认终端进程状态时跳过并记录原因，不启动未运行的终端。
- 交互式终端手动启动时，可给 `restart:desktop:remote` / `restart:desktop:local` / `dev:host` / `mobile:sim:start` 传 `--detach-terminal` 或设置 `CINDY_DEV_TERMINAL_DETACH=1`（环境开关仅对交互式 TTY 生效，防无头调用方退出误判；派生标签页写入 `CINDY_DEV_TERMINAL_SPAWNED=1` 防递归，`--reuse-terminal` 始终优先）；其他根 `package.json` 脚本可用 `pnpm dev:terminal <script> [args...]` 直接在 Ghostty 命名标签页中启动。

## 个人打包

本 fork 默认供个人使用，默认不向 upstream 提 PR。用户说「打包」时直接在当前 checkout
运行基础构建：

```bash
pnpm package -- --region cn
```

根入口调用 `package-desktop.mjs --local`，默认只打当前 Node 架构（macOS 不再连打
ARM 和 Intel）。本 fork 的维护者未指定区域时按中国大陆版处理，Agent 必须显式传
`--region cn`；只有明确要求国际版才传 `--region global`。底层脚本省略区域时仍默认
Global，因此不能省略参数来执行本 fork 的个人打包。
允许打包当前未提交的改动。单纯打包不创建分支、不提交、不推送或提 PR，也不前置单测、
覆盖率、typecheck、lint、全仓检查或独立 review。实际构建失败时按报错修复。

个人模式跳过 packaged smoke。依赖准备、编译、资源和迁移文件完整性检查照常执行。
**macOS 默认交付 Developer ID 签名版，不做 Apple 公证**；不索取公证凭据，也不因
缺少公证凭据改交 ad-hoc 包。现有 `pnpm package` 基础入口仍先生成 ad-hoc 包，
Agent 必须完成下述签名收尾后才算打包完成：

1. 核对 `security find-identity -v -p codesigning` 中的可用 Developer ID Application
   身份。本机已验证可用的是 `Developer ID Application: Tools UG (KQY8A3BNVG)`，
   Team ID 为 `KQY8A3BNVG`；证书不可用时如实报告，不静默降级。
2. 核对 `apps/desktop/out/Cindy-darwin-<arch>/Cindy.app` 的 bundle ID；中国大陆版
   必须为 `com.xd.cindycn`。复用 `apps/desktop/scripts/ci/lib.mjs` 导出的
   `signMacAppWithIdentity`，传入基础构建生成的 `release/build-helper.entitlements`、
   `release/build-main.entitlements`、上述签名身份与目标架构，逐层签名原生组件、
   Helper、Framework 和主应用。该函数执行 `codesign --verify --deep --strict`。
3. 签名通过后用 `ditto -c -k --keepParent` 重新压缩 `.app`，中国大陆版最终文件名为
   `cindy-cn-unversioned-<arch>-developer-id.zip`，存入下述 `cn` 产物目录。
   校验 ZIP 完整性、包内 bundle ID 和 Developer ID 证书链；交付新签名包的路径。
   若保存签名包元数据，单独记录其 SHA256、大小、区域、源码提交、签名身份及
   `notarized: false`，不要沿用基础 ad-hoc ZIP 的哈希或签名状态。

Developer ID 签名不等于 Apple 公证，也不代表远程控制已经实机验收；交付时如实说明。
版本固定为既有的 `0.0.0` 本地包，不参与自动更新；要更新自己的安装请重新打包。

产物位于 `apps/desktop/release/artifacts/<region>/unversioned/<platform>-<arch>/`：
macOS 为 ZIP（包含 `.app`），Windows 为 Setup.exe，Linux 为 deb。
只在用户要求安装时替换已安装应用；单纯打包结束后给出产物路径即可。

macOS 打包需要 Node 22（`engines` 要求 ≥22.12）。在 Node 26 下 electron-packager 解压
Electron 时进程会悄无声息地退出，最终报 `packaged Cindy source metadata missing`；遇到
时先把 nodejs.org 官方发行的 Node 22 放到 `PATH` 最前面重打。不要用 Homebrew 的 node@22：它动态链接
libnode、缺少单文件可执行的标记，打包远程守护进程时报 `Could not find the sentinel NODE_SEA_FUSE_…`。

打包时 Forge 进程的 Node 堆上限默认取本机内存的一半（按整 GiB 取，8–16 GiB）；显式设置的
`NODE_OPTIONS` 堆上限仍优先，入口见 `apps/desktop/scripts/ci/package-lib.mjs` 的
`packageHeapLimitMiB`。固定 8 GiB 时，Renderer 构建曾报 `JavaScript heap out of memory`，
随后同样以 `packaged Cindy source metadata missing` 失败；看到该报错先查日志里有没有 OOM。

### 打包并替换本机安装（macOS）

用户明确要求替换本机安装时，在得到 Developer ID 签名 ZIP 之后执行：

```bash
pnpm package:install -- --region cn          # 国际版用 --region global
pnpm package:install -- --region cn --dry-run  # 只做预检，不替换
```

脚本是 `apps/desktop/scripts/install-local-build.mjs`，替换步骤在
`install-local-build-worker.sh`。它可以在本机 Cindy 的任务里运行：

1. 预检（失败不改任何东西）：把 ZIP 解压到 `~/Library/Caches/cindy-local-install/`，
   校验 bundle ID、Developer ID 签名、Team ID `KQY8A3BNVG` 与本机架构；已安装 App 的
   bundle ID 与新包不同（例如中国大陆版换国际版）时拒绝替换。
2. 交接：把替换脚本包进一个临时小 App，用 `open` 交给 LaunchServices 启动，使它成为
   launchd 的子进程而不是 Cindy 的。直接从 Cindy 任务里派生的进程（即使 `setsid`
   脱离会话）会在 Cindy 退出时被一并结束，这是实测结论，不要改回派生。临时 App 随
   暂存目录删除，不注册任何开机或常驻任务。脚本只用系统自带命令，并记录收到的信号。
3. 替换：默认等 15 秒（`--delay` 可调），让调用它的 Agent 先回完消息；然后给 Cindy
   主进程发 SIGTERM（走正常退出流程，不弹确认框），60 秒内没退出就放弃、不做替换；
   退出后把旧版移到 `backups/`（保留最近两份），放入新版并打开。
4. 健康检查：新版须在 60 秒内启动并持续运行 10 秒；否则自动恢复旧版并重新打开，
   失败的新版留在 `failed-<时间>.app`。
5. 自动续跑：脚本重开 Cindy（新版或恢复的旧版）时带启动参数
   `--resume-interrupted-tasks`。带这个参数启动时，被这次退出打断的任务（通常就是
   发起替换的那个任务）不弹「继续上次中断的任务」，直接按默认全选发出与「继续」
   相同的续跑；每个进程只生效一次，手动启动或崩溃重启仍照常弹窗。需要保留弹窗时给
   `pnpm package:install` 加 `--ask-resume`。参数由
   `apps/desktop/src/main/launchResumeInterruptedTasks.ts` 读取，不认识它的旧版会忽略。

进度写在 `~/Library/Caches/cindy-local-install/install.log`，结果在同目录的
`status.json`（`ok`／`rolled_back`／`failed`）。替换期间本机 Cindy 和远程连接会中断，
新版启动后需等它重新连上；Agent 回复用户时要说明这一点，重开后可读 `status.json` 核对结果。

`status.json` 的 `warning` 非空时，要原样告诉用户，不能只报 `ok`：`ok` 只代表新版连续运行了
10 秒。macOS 的 loginwindow 会向后台任务管理（BTM）询问 App 是否可在后台运行；Cindy 被拒绝时，
它转入非前台约 2 分钟后，只要系统认定它「从未对用户可见」就会被强杀，日志是
`has never been user-visible`。这在进程已运行十几小时后也可能发生，而 worker 早已退出，不会重新
拉起 Cindy。实测无人值守替换后，App 即使成为最前台进程也可能被这样判定，所以补一次激活不能解决；
日志里唯一的放行路径是 BTM 允许后台运行，需要用户在系统设置里打开。排查时用：

```bash
log show --last 1d --style compact --info --predicate \
  'process == "loginwindow" AND category == "quitsupport" AND eventMessage CONTAINS "Cindy"'
```

### 跨机传包与替换（macOS）

把已签名的个人包同步到另一台同账号 Mac（或执行其他跨机任务）前，先完成两项前置检查，不要等用户提醒再补救：

1. **先检查协同能力**：主动确认当前任务是否已启用协同模式、以及当前工具面是否具备 `cindy_orca` 或内置跨机传输能力。能走协同就直接用协同；若当前引擎或任务未挂协同工具但任务明显适合协同，先向用户说明当前缺少协同能力或提示开启协同，再决定是否退回普通远程任务。
2. **先核对双端网络连通性再定传输方向**：若采用点对点临时传输（如一次性带 token 的 HTTP），先确认源机与目标机各自所在网段以及谁能主动连谁，再决定拉取或推送，不要盲目起下载服务。例如源机在家庭网 + 公司 VPN、目标机在公司内网时，公司内网通常无法反向连回家庭网或 VPN 客户端 IP，但 VPN 端可以直连公司内网 IP，应直接由源机主动推送给目标机。
3. **保护目标机工作区并做重启后复核**：跨机覆盖安装优先把签名包与最新 `install-local-build.mjs` / `install-local-build-worker.sh` 放到目标机 `~/Library/Caches/cindy-local-install/incoming/` 独立执行，不碰目标机仓库里的未提交改动。替换完成后关闭临时传输服务、清理 `incoming/`，并核对目标机的 `status.json`（`ok`）、`cindy-source.json`（目标提交）以及新主进程不携带代理环境变量。

需要正式发布产物或完整打包验收时使用原有 `pnpm release:package`，其默认行为保持不变。
`--local` 不接受 `--version`，避免把未验收的个人包混入版本化发布流程。
