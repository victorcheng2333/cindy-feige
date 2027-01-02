# 本 fork 的维护约定

> **读取时机**：在本 fork（`victorcheng2333/cindy-feige`，个人维护、不回合上游）里同步上游、提交推送、整理提交历史、打包并替换多台 Mac，或新增 fork 自有功能之前
> **适用路径**：按主题

这份文件记录维护者在多台电脑上开发本 fork 时共用的约定。Cindy 的记忆只保存在当前电脑上，
不会跨电脑同步；需要每台电脑都遵守的约定写在这里，随仓库同步。只和某一台电脑有关的偏好
（例如那台电脑的真机、账号）留在那台电脑的 Cindy 记忆里。

## 一、两台电脑协作

- 每次开始开发前先在 main 上 `git pull --ff-only origin main`，拿到另一台电脑推的提交。
- 维护者要求提交推送时，默认在 `main` 提交并推送到 `origin/main`。若维护者指定其他分支或要求走 PR，按当次要求执行。
- 本地 main 和 `origin/main` 两边各有新提交时，用 rebase 把本地未推送的提交排到远端之后，
  不留 `Merge origin/main` 合并提交；rebase 冲突无法干净解决时才退回普通合并。
- 已推送的提交默认不改写。确需整理（例如压缩提交）时，只改写还没被另一台电脑拉取的那部分，
  先向维护者确认，再用 `git push --force-with-lease=main:<预期远端提交>` 推送。
- 工作区有别的任务没提交的改动时，不擅自暂存、重置或覆盖；需要切换版本时先问维护者，
  并另存一份补丁备份。

## 二、同步上游

- `upstream`（makecindy/cindy）只读，只向 `origin` 推送，不向上游提 PR。
- 合并上游用合并提交，标题写 `Merge upstream/main (<短哈希>) into main`。冲突要同时保留 fork 功能
  和上游改动，合并后跑类型检查、相关单测和独立审查，再推送并盯完 CI。
- 合并前先跑 `node scripts/fork/upstream-sync.mjs setup`：冲突处会多显示合并前的原始版本（zdiff3），
  中断后重做合并时自动套用之前的解决办法（rerere，不自动暂存，仍要逐个确认）。每台电脑跑一次即可，重复跑无副作用。
- 冲突解决完、提交前跑 `node scripts/fork/upstream-sync.mjs preserve`，检查 fork 改过的代码有没有被冲掉。
  「必须逐条说明」里的每一处，要么恢复 fork 的写法，要么在合并总结里写明为什么有意放弃；独立审查要逐条核对这份清单，
  有没说明的就不推送。「仅供参考」的是看起来已改写或移走的行，抽查即可。合并提交后可用 `--merge HEAD` 复查。
- 提交前跑 `node scripts/fork/upstream-sync.mjs tests`，跑 fork 新增或改过的全部测试，不只跑冲突文件相关的测试；
  它按各测试所属的层（unit、guard、db 等，Host 和 Cindy Chrome 用 node:test）分别运行，列为「没有可自动运行的方式」的
  要手动验证并写进总结。提示 better-sqlite3 和当前 Node 不匹配时，先用同一个 Node 跑 `node scripts/ensure-deps.mjs`。
  个人 CI 只做类型检查，CI 全绿不代表功能没坏。
- fork 改了上游逻辑的修复，都要配一条能在被冲掉时失败的测试，上面的 `tests` 会在每次同步时自动跑到它。
- 每个提交都带 `Signed-off-by`；Agent 参与的提交再加 `Assisted-by: Cindy (https://cindy.app)`。
- Cindy Chrome 插件每次改动都会升版本号。推送前把同一功能的零碎提交压成一个，只保留最终版本号。

## 三、fork 代码写法（对齐上游 Host 迁移）

上游正在把桌面主进程里的后台逻辑迁到零 Electron 的 cindy-host（见
[架构原则与不变量](architecture-invariants.md)）。fork 的新代码按同样方向写，既不新增迁移债，
也能减少同步冲突：

- 新的后台逻辑、SQLite 写入和 profile 目录文件写入，放进不依赖 Electron 的核心文件
  （`*Core.ts`、`packages/*`，或 fork 自有的独立模块）。桌面处理函数只留几行转接。
- 不在上游文件里写成段的新逻辑，只留接入调用。Cindy Chrome 侧边栏在上游文件里的全部接入点，
  记在 [upstream-touchpoints.md](../../plugins/cindy-chrome/docs/upstream-touchpoints.md)，改动接入点时同步更新。
- 新增主进程通道优先在 Host 实现。暂时只能放桌面端的 fork 通道，登记到
  `docs/host/channel-debt-baseline.json`；同步上游时保留 fork 登记的条目。
- 上游的 `pnpm check:host-migration-direction` 合入后，同步时运行一次，确认 fork 自己的增量没有往旧路径堆逻辑。

## 四、打包与替换多台 Mac

- 打包按 [个人打包](desktop-development.md#个人打包)：在仓库根目录运行
  `NODE_OPTIONS=--max-old-space-size=12288 pnpm package -- --region cn`。装依赖、跑测试、打包和签名
  统一用 nodejs.org 官方发行的 Node 22（如仓库内已忽略的 `tmp/official-node/node-v22.22.2-darwin-arm64/bin`，
  `export PATH="$PWD/tmp/official-node/node-v22.22.2-darwin-arm64/bin:$PATH"`）：Node 25 过不了 Expo 58 的
  引擎检查，Node 26 打包会静默中断；Homebrew 的 node@22 动态链接 libnode、缺少单文件可执行的标记，
  打包远程守护进程时报 `Could not find the sentinel NODE_SEA_FUSE_…`。目录不存在时从 nodejs.org 下载对应架构的
  `node-v22.x-darwin-<arch>.tar.xz`，核对 `SHASUMS256.txt` 后解压到该处。
- 同架构的多台 Mac 只构建和签名一次，再把同一个签名包分发过去，不在每台电脑上重新编译。流程见
  [跨机传包与替换](desktop-development.md#跨机传包与替换macos)：源电脑经 Cindy 里配好的 SSH 主机，
  把签名包和最新的 `install-local-build.mjs`、`install-local-build-worker.sh` 推到目标电脑的
  `~/Library/Caches/cindy-local-install/incoming/`；在目标电脑核对哈希、签名和区域后，用
  `node install-local-build.mjs --zip <包路径>` 替换；替换后核对 `status.json` 为 `ok`、
  `cindy-source.json` 是目标提交、新主进程不带代理环境变量，最后清掉 `incoming/`。
- iOS 个人包（开发签名、Ad Hoc、TestFlight）安装或上传前，运行
  `python3 scripts/personal-build/mobile-ios.py verify-push <Cindy.app>` 确认带了极光配置；不通过就不要装，
  漏配置的包会让手机的推送令牌失效，换回正常包也不一定自动恢复。配置来源见[个人极光推送](../jpush-personal-push.md#配置-ios)。

## 五、称呼

- 「猫猫」指 [Mac 猫猫](../../apps/remote-mac-usage/README.md)，「iOS 猫猫」指 [iOS 猫猫](../../apps/remote-ios-usage/README.md)。

## 六、fork 自有界面偏好

同步上游时保留以下偏好；上游改到相关界面时，合并后要确认偏好仍然生效。

- **桌面项目任务默认立即创建独立副本**。未设置偏好时，任务启动即检出工作区，避免只读查询阶段缺少 Computer Use。
  已选的项目偏好优先于全局偏好，保留「按需创建」和直接使用原目录的选择。新任务页和同步给其他设备的全局默认值
  共用 `apps/desktop/src/renderer/state/newMakerDraft.ts` 的 `resolveProjectWorktreeMode`。
  同步上游后用 `apps/desktop/src/renderer/__tests__/newMakerDraft.test.ts` 验证默认值、偏好持久化和跨设备同步。
- **手机模型选择器保持最简**：只留顶部 Claude / Codex / Pi / Agy 切换和模型列表，不显示搜索框和来源图标栏。
  开关是 `apps/mobile/src/session/localModelPickerPreference.ts` 的 `LOCAL_PREFERENCE_MINIMAL_MODEL_PICKER`，
  iOS 与 Android 两个视图（`UnifiedModelPickerView.ios.tsx`、`UnifiedModelPickerView.tsx`）都引用它；上游的搜索与来源栏代码原样保留，减少合并冲突。
  同一开关下，「全部」列表里已被智能路由完全覆盖的来源不再单独列出（如 Claude-68 只显示智能路由那一项）；
  当前任务正直接用这个来源、来源还有路由没覆盖的模型、或正在搜索时照常列出。实现在 `UnifiedModelPickerSheet.tsx` 的分组构建处。
- **电脑组的组员也单独列出**：模型列表、设置页与应用远程模型目录里，组那一项照常显示，组里的电脑与分享也各自单独列出，
  直接选组员就固定在那台运行、不经组分配。改在 `apps/desktop/src/shared/remoteProviderGroups.ts` 与
  `apps/mobile/src/session/remoteProviderGroups.ts`，它们返回空的 `hidden` / `memberOf`。
- **官方目录未收录的 Claude 型号由 fork 补价**：`packages/model-providers/src/forkRegistrySupplement.ts` 给在线目录和内置目录
  补上 Opus 5.6、Sonnet 5.6 的条目与官方价格（含 1 小时缓存写入价），接入点在 `builtin.ts` 与 `catalog.ts` 的 `parseCatalog`。
  目录里已有同一型号时自动以官方条目为准；上游内置目录收录后即可删掉对应项。
- **冷启动不弹额度不足通知**：菜单栏面板启动后 3 分钟内只记录额度状态、不发「额度不足」系统通知（刚启动时数据未就绪会被误判成
  「由够用变不足」）；之后真的变成不足时照常通知。改在 `apps/desktop/src/main/quota-overview/panelController.ts` 的
  `STARTUP_LOW_ALERT_QUIET_MS`。
- **信箱模式「执行中」置顶且「待处理」默认只展示前 5 条**：桌面端与手机端信箱分组顺序统一为 `working → inbox → snoozed → archived`
  （「执行中」与「待处理」默认展开），且两端「待处理」默认只展示前 5 条，其余收起可点击展开/收起。桌面端在
  `apps/desktop/src/renderer/features/cc-agent/sidebar/TaskInboxSectionList.tsx`（`TASK_INBOX_SECTIONS` /
  `TASK_INBOX_PENDING_PREVIEW_LIMIT`）与 `TaskInbox.tsx`，手机端在 `apps/mobile/src/session/homeSections.ts`
  （`MOBILE_INBOX_PENDING_PREVIEW_LIMIT` / `sliceInboxPendingRows`）与 `HomeSurface.tsx`。
- **桌面侧栏项目名保持常规字重和次级灰色**：不采用上游 #24995 的半粗深色标题。改在
  `apps/desktop/src/renderer/features/cc-agent/sidebar/sections/ProjectNode.tsx` 的 `ProjectHeader`，
  同步上游后跑同目录上层的 `__tests__/projectHierarchy.test.tsx` 验证。
- **手机「用量概览」分「额度」「用量」两页**：默认「额度」页，按账号去重显示所有在线电脑上的 Claude / Antigravity / Codex 额度；
  Token 图表、年度回顾和电脑切换在「用量」页，其他来源与智能路由收在「额度」页底部。开关是
  `apps/mobile/src/widgets/quotaAccounts/preference.ts` 的 `LOCAL_PREFERENCE_QUOTA_ACCOUNT_TABS`，上游原布局保留。
  解析与去重在 `packages/maker-shared/src/subscriptionQuotaAccounts.ts`，与 iOS 猫猫共用。
  iOS 小组件链接带 `view`：「订阅余量」进「额度」，「每日用量」进「用量」。
  账号顺序与上次读数的规则见 [macos-menu-bar-quota.md](../design-rules/macos-menu-bar-quota.md)，退出登录的清理接在 `AuthContext.tsx`。
  同步上游后跑 `quotaAccounts`、`usageQuotaTabs`、`nativeIntent`、`usageWidgetPlugin` 四个手机端测试和 `maker-shared` 的 `quotaAccountsCache` 测试验证。
- **Mac 菜单栏面板的「账号额度」二级页**：入口在额度标题行右侧，规则见 [macos-menu-bar-quota.md](../design-rules/macos-menu-bar-quota.md)。
  主进程在 `apps/desktop/src/main/quota-overview/accountCards.ts` 与 `accountCardsCore.ts`，原生页是
  `macos-menubar-helper.swift` 的 `AccountsPage`。同步上游后跑 `accountCards.test.ts` 与 `pnpm --filter desktop exec node native/menubar/test.mjs`。
- **桌面端默认应用图标是戴墨镜的柴犬**：母版是 `apps/desktop/resources/icon-master-1024.png`，改图后运行
  `node apps/desktop/scripts/generate-mac-icns.mjs` 与 `generate-win-ico.mjs`；上游原图保留为应用图标选项「Cindy 原版」（`cindy`）。
  同步上游时保留 fork 的这几张图。替换安装后 Dock 仍显示旧图标，是 macOS 图标缓存：对 `/Applications/Cindy.app`
  执行 `touch` 和 `lsregister -f`，再 `killall Dock`。
- **启动页、登录页与新任务页头像用柴犬「飞仔」**：开关是 `apps/desktop/src/renderer/components/login/shiba/preference.ts` 的
  `LOCAL_PREFERENCE_SHIBA_STAGE`，画面、布局和文案选择都在同目录，图片在 `assets/login/shiba/`，文案键是 `splash.feizai.*`。
  上游原画面和测试保留（那三个测试文件里把开关设为 false），上游文件只有 `LoginBrandStage.tsx`、`LoginStage.tsx`、`SplashScreen.tsx` 和新任务页头像 `ThemeBrandLockup.tsx` 四处接入。
  远控遮屏的插画（`privacyScreenHtml.ts`）和远程桌面设置页配图（`system-settings/remote-desktop.png`，由 `PermissionIcon.swift` 从应用图标生成）也换成了飞仔。
  飞仔的耳朵、脸和项圈必须完整露出，卡片、文字和窗口边缘都不能遮挡。
  同步上游后跑 `components/login/shiba` 的测试与 `pnpm ui:check --page shiba-splash --case all --theme all`。
- **手机端和 Chrome 插件也用飞仔**：手机开关是 `apps/mobile/src/auth/feizai/preference.ts` 的 `LOCAL_PREFERENCE_FEIZAI_STAGE`，
  布局在同目录，画面在 `src/components/feizai/`，图片在 `assets/login/feizai/`；接入点是 `MobileLoginHandoffStage.tsx` 与 `LoginSkinControls.tsx`。
  应用图标 `apps/mobile/assets/icon.png` 与桌面母版同图，iOS 原生启动底色在 `app.json` 里改为绿色，Android 原生启动画面仍是上游的。
  Chrome 插件图标由 `plugins/cindy-chrome/scripts/make-icons.sh` 从同一母版生成。同步上游后跑 `src/auth/feizai` 的测试。
- **Grok 引擎是本地 ACP 插件**：源码在 `plugins/grok-build-acp`，自带 2.x 运行时和独立登录，不碰终端里的 `grok`。
  客户端里只有两处接入：原版模型选择器的插件引擎标签（`VendorSegmentedSwitcher.tsx`、`ModelSelector.tsx`、`PluginEnginesSection.tsx` 的 `compact`），
  以及常热备用进程（`maker-host/pluginEngineSpares.ts`，接在 `acpHostCore.ts`，只对 Grok 的本机任务生效，引擎键写在该文件里）。
  手机端由 `apps/mobile/src/session/UnifiedModelPickerTabs.tsx` 包在上游选择器外面，给插件引擎单独的标签；图标按型号在 `pluginEngineBrand.ts` 里选。
  插件会告诉 Grok「Cindy 已经起好标题」，因为账号里的改标题规则会让它每轮多跑一两次请求去找不存在的工具。
  手机端选 Grok 的入口（新建、任务中、自动化、伙伴、协作成员、创建失败后重选）都要传 `speedConfigurable` 并在提交时带上 `fastMode`；
  电脑端新增可调项时，逐个核对这些入口，没传的入口不显示速度。
  改插件或升级 Grok CLI 后跑 `node --test plugins/grok-build-acp/tests/plugin.test.mjs`，再跑 `node plugins/grok-build-acp/tests/live.mjs`（用真实账号，会消耗少量额度）。
  同步上游后跑桌面端的 `pluginEngineSpares`、`pluginEngineTab` 和手机端的 `pluginEngineTabs` 测试。

## 七、飞书里的任务链接

飞书不放行 `cindy://`，所以个人和官方飞书机器人发出的任务链接都改写成自建中转页的 https 链接，
由网页按设备拉起 Cindy：电脑用 `cindy://`，手机用 `cindycn://`。

- 网址在 `apps/desktop/src/main/im/feishu/feishuTaskLinkPage.ts`，桌面和 Host 共用；只有国内版改写。
- 网页源码在 `deploy/feishu-task-link/index.html`，用 XD Sites 发布到站点 `cindycn-open`，只能在公司网络打开。
  换地址时两处一起改。
- 上游的 #17694 撤回了同类改写（它依赖的官方中转页没有上线）。同步上游时保留 fork 的
  `packages/lizi-im/src/feishu/sessionLinks.ts` 和各处的 `shareBaseUrl` 接线，不要跟着删。
