# Cindy Chrome 侧边栏：桌面端接入上游的位置

这份清单只给 fork 同步上游时用。Cindy Chrome 侧边栏不会合回上游，所以这里的目标只有一个：从上游合并代码时，冲突要少，修起来也要快。

## 规则

- 侧边栏的逻辑都放在 fork 自己的文件里。上游文件只留接入调用，不在上游文件里写成段的新逻辑。
- 合并上游起冲突时，先保留上游的写法，再按下表把接入调用补回去。不要把逻辑搬回上游文件。
- 新增接入点时，先想能不能放进下面的 fork 自有文件；放不进去，就把它补进本清单。

## fork 自有文件（上游没有，不会冲突）

| 文件 | 内容 |
| --- | --- |
| `plugins/cindy-chrome/**` | 插件、扩展、侧边栏，以及它们的测试 |
| `packages/lizi-mcps/src/browser/sidebar-page-reads.ts` | 同一份侧栏浏览器授权最多并发读三页。多页一起读完且仍有页面排队时，最后一页等下一页打开后再关，最多等 3 秒 |
| `apps/desktop/src/main/mcp-integrations/browser-backend/user-browser-leases.ts` | 侧边栏对话借用用户当前标签页之后的规则：网站范围、越站拦截、禁用的读取方式、有实际后果的步骤怎么提示 |
| `apps/desktop/src/main/browser-extension/side-panel-relay.ts` | 侧边栏进度（步骤、时间线、等用户回答）、扩展能力声明、等用户的时间不计入超时 |
| `apps/desktop/src/main/browser-extension/tab-leases.ts` | 标签页借用记录，以及当前任务的权限模式 |
| `apps/desktop/src/main/maker-ipc/pluginChatSettings.ts` | 侧栏更改项目或权限时校验原任务、项目授权、版本与执行状态 |
| `apps/desktop/src/main/maker-ipc/pluginTaskInteractions.ts` | 在侧边栏里直接回答任务的等待项 |
| `apps/desktop/src/main/maker-ipc/pluginTaskWorkPresentation.ts` | 在插件读取任务消息时复用 `@cindy/maker-shared` 生成与 App 一致的步骤文案、状态和思考标题（不透传命令行原文） |
| `apps/desktop/src/main/maker-ipc/pluginTaskMedia.ts`、`pluginTaskMedia.desktop.ts` | 侧边栏读取回答里引用的图片、视频、音频：只读本任务回答提到过的文件，本机路径限定在任务目录内；图片过大时缩小，视频音频分段传。带 `file: true` 时按原样读取任务交付的文件：来源只认交付工具的结果，`deliver_files` 交付的可以在任务目录外，但必须仍是当时那个文件且不在敏感目录 |
| `apps/desktop/src/renderer/components/chat/GeneratedFilesCard.tsx` | 远程查看任务时，AI 明确交付的文件在核对结果为「未知」（例如在项目目录外）时照常显示卡片，确认已删除或无权限的仍隐藏 |
| `apps/desktop/src/main/maker-ipc/pluginTaskPrewarmCore.ts` | 侧边栏输入时预热插件任务：在发送锁内应用待切换的路由，出锁后交给 App 的预热器启动会话（不阻塞、不发送） |
| `apps/desktop/src/shared/agentDevicePrewarm.ts` | 哪些引擎能在用户自己的另一台电脑上预热（Agy、Claude Code、Codex；模型共享不预热），App 输入框与插件任务共用 |
| `apps/desktop/src/main/maker-ipc/pluginTaskCall.ts` | 侧边栏执行回答里的插件按钮：只执行本任务回答给出的按钮、固定参数不能改，走 App 自己按钮那条授权链路 |
| `apps/desktop/src/main/localDb/chromeChatSessions.ts` | 认出侧边栏对话的任务（Chrome 插件建的插件任务），给任务列表带上 `chromeChat` |
| `apps/desktop/src/renderer/features/cc-agent/lib/chromeSidebarGroup.ts` | 侧边栏「Chrome」分组：把没选项目的侧边栏对话从【对话】里分出来，以及分组开关的读写 |
| `apps/mobile/src/session/chromeHomeGroup.ts` | 手机首页的「Chrome」分组：按电脑发来的 `chromeChat` 把没选项目的侧边栏对话从对话里分出来，并把 IM 分组行改成 `chrome` 分组行 |
| `apps/desktop/src/main/cindy-brain/userBubbleMirror.ts` | 把「我的消息气泡颜色」与「任务运行时默认行为（排队/插话）」带给插件读取的应用信息 |
| `apps/desktop/src/main/maker-ipc/sessionRuntimeUsageSummary.ts` | 为 `get_session_runtime` 读取单任务的累计用量、费用、实时/持久化上下文占用与总提问轮数（复用 `pluginTaskCore.ts` 汇总函数） |
| `apps/desktop/src/renderer/components/chat/selectionQuoteText.ts` | 选中文字引用的取位与取字：按钮放在松手处、上下自适应和夹取，按段落/列表/表格整理选中的文字，4000 字加省略号。从上游 `SelectionQuoteButton.tsx` 原样搬出，App 和侧边栏共用（`scripts/vendor-quotes.ts` 打进扩展的 `vendor/chat-quotes.js`） |
| `apps/desktop/src/shared/pluginMessageQuotes.ts` | 插件任务消息里的引用：插件按 App 的 `chatQuotes` 格式写引用并去掉混进来的引用标记；桌面端只在消息确实是「引用与正文交叉排列」的规范形式时才保留 `quotesEncoded`。同一份代码打进扩展的 `vendor/chat-quotes.js` |
| `apps/desktop/src/main/maker-ipc/pluginTaskTitleCore.ts` | 将网页主题和提问放在长引用之前。 |
| 上面这些文件对应的 `__tests__` | 租约规则在 `user-browser-backend.test.ts` 里通过后端的公开接口来测，所以合并时接入点被冲掉，这些测试会直接失败；`pluginTaskWaitingWiring.guard.test.ts` 检查 `register.ts` 里的等待判断接线 |

## 上游文件里的接入点

### 浏览器后端 `mcp-integrations/browser-backend/user-browser-backend.ts`

| 位置 | 接入调用 |
| --- | --- |
| 导入 | 从 `./user-browser-leases.js` 导入 |
| `UserBrowserBackendOptions` | `extends UserBrowserLeaseOptions` |
| 类字段 | `leases = new UserBrowserLeases({...})`，用闭包把后端内部方法交给租约层 |
| `call()` | 开头调用 `this.leases.enter(request)`：判断租约，拒绝禁用的读取方式 |
| `dispose()` | `this.leases.clear()` |
| `actWithTask()` | `this.leases.payload(...)`，以及调用 `bridge.act` 时展开 `this.leases.actOptions(taskId, payload)` |
| `failureResult()` | `CONFIRMATION_REQUIRED` 交给 `confirmationRequired`；提示文案改用 `leaseFailureMessage(error) ??` |
| `locate()` | 多一个参数 `scope?: LeaseScope`，函数开头先走 `this.leases.locate` |
| snapshot / act / tab 操作 / upload 调用 `locate` 的地方 | 第 5 个参数传 `this.leases.of(req)` |
| status 的 `note` | `this.leases.statusNote(req) ??` 加原文案 |
| `handleTabs()` | 开头调用 `this.leases.tabs(req, gate.control)` |
| `handleOpen()` | `this.leases.openTarget`、仅对有授权的临时读取传递 `temporaryRead`；`pickClient` 参数里加 `?? leased?.clientId`；`guardUnsupported`；登记新页面后调用 `this.leases.opened` |
| `handleAct()` | 定位到页面后调用 `this.leases.userTabGuard`；`confirmExtra = this.leases.confirm(...)`，并在两处展开 |
| `handleTabAction()` | 调用 `this.leases.userTabGuard`；截图结果里展开 `screenshotViewport(...)` |
| `handleDomRead()` | 页面阻止脚本时，完整功能扩展用 `text` 读取最多 30,000 个字符，再按偏移量切片。旧扩展继续使用 `extract`。结构化提取的单字段上限不变。 |

### 扩展通道 `browser-extension/bridge.ts`

| 位置 | 接入内容 |
| --- | --- |
| 导入 | 从 `./side-panel-relay.js` 导入；从 `./policy.js` 导入 `BROWSER_EXTENSION_PAGE_GUARD_CAPABILITY` 和 `browserExtensionSite` |
| 类型字段 | `BrowserExtensionActOptions.site/sites`、`BrowserExtensionClientInfo.capabilities`、`Client.capabilities`、`Job.sites`、`RelayItem.waitingSince/waitedMs`；`progress` 写成 `SidePanelProgress & {...}` |
| 扩展握手 | 用 `parseExtensionCapabilities` 读取 `x-my-browser-capabilities`；能力列表里加 `learning-push-v1`、`learning-image-v1`、`learning-images-v1`、`learning-answer-v1` |
| `/authorize` | `job.sites` 不包含当前网站时，返回 `PAGE_LEASE_ENDED` |
| relay 过期判断（两处） | `relayExpiresAt(item, this.now())` |
| `relayProgress()` | `sidePanelProgress`、`trackRelayWaiting`，用 `relayProgressChanged` 判断后调用 `notifyLearningUpdate` |
| `relayResult()` | 调用 `notifyLearningUpdate` |
| `act()` | 发出 `guard` 时要求扩展具备 `page-guard-v1`；`sites = jobSites(options)` |

### 其他上游文件

| 文件 | 接入内容 |
| --- | --- |
| `browser-extension/relay-protocol.ts` | 等用户的时长 `waitForUser`、`answer` 操作、图片、步骤/时间线（含可选 `label`、`empty`）/等待项的解析，以及 `unknown` + `STEP_HALTED`（上游很少改这个文件） |
| `browser-extension/policy.ts` | `BROWSER_EXTENSION_GUARDED_ACTIONS`、`BROWSER_EXTENSION_PAGE_GUARD_CAPABILITY`、`browserExtensionSite`。仅为受保护的 `open` 接受可选的 `sourceTabId` 和 `temporaryRead`。前者只选窗口，后者标识临时读取 |
| `mcp-integrations/browser.ts` | 额外建一个带租约的用户浏览器后端（`createLeasedUserBrowserBackend`、`isTabLeased`），清理时也要清它。用 `getSidebarReadScope` 提供当前授权给临时读取队列 |
| `packages/browser-control-runtime/src/types.ts` | `BrowserControlRequest.temporaryRead` 仅用于传递内部临时读取标记，普通打开和保留页面不携带 |
| `packages/lizi-mcps/src/types.ts`、`providers.ts`、`browser/tools.ts` | 通过绑定的会话获得侧栏读取范围，仅在有授权且无需保留新页时使用 `readSidebarPage`。读取途中更换授权时停止向其他后端派发 |
| `cindy-brain/browserExtensionSlot.ts` | 插件操作 `leaseTab`（可以不带 `tabId`：没有网页的对话只借用户的浏览器）/ `releaseTab`；插件停用时释放租约 |
| `maker-ipc/register.ts` | 插件任务操作 `setNotificationsMuted`；任务视图里的 `notificationsMuted`；写权限被拒时返回 `reason: 'declined'`；`createPluginTaskInteractions` 接线；`readMessages` 传入 `createLocalizedToolRowWording()` |
| `maker-ipc/pluginTaskMessagesCore.ts` | `readPluginTaskMessages` 经 `presentPluginTaskMessages` 给消息附上可选 `work` 展示文案与状态 |
| `maker-ipc/pluginTaskService.ts`、`cindy-brain/taskSlot.ts`、`shared/pluginTasks.ts` | `setNotificationsMuted`、`interaction`、`answer` 三个任务操作的定义和校验 |
| `maker-ipc/register.ts`、`cindy-brain/taskSlot.ts`、`shared/pluginTasks.ts`、`shared/ghostPageBridge.ts` | 插件任务操作 `readMedia`、`callPlugin`；`register.ts` 的任务视图多一个 `waitingForUser` |
| `localDb/sessionQueries.ts`、`localDb/mapper.ts`、`renderer/lib/ccAgent.types.ts` | 任务列表查询选出 `chromeChat`，映射到 `Session.chromeChat` |
| `renderer/features/cc-agent/lib/mainListModel.ts` | 列表项类型 `chrome-group`；`buildMainListEntries` 的 `groupChrome` 分区；`dialogueGroupActionSessions` 排除；设备分组与取会话两处加上 `chrome-group` |
| `renderer/features/cc-agent/hooks/useSidebarFilter.ts`、`hooks/useMainListEntries.ts` | `groupChrome` 状态与传递 |
| `renderer/features/cc-agent/sidebar/SidebarFilterPopover.tsx` | 分组设置里的「Chrome」开关 |
| `renderer/features/cc-agent/sidebar/sections/ProjectsSection.tsx` | 「Chrome」分组的折叠键与渲染（和 IM、插件分组同一分支） |
| `renderer/i18n/locales/*/common.json` | `ccAgent.sidebar.filterGroupBy.chrome`、`groupSummary.chrome`、`filterGroupByHint.chrome` |

### 手机端（`apps/mobile/src`）

电脑发给手机的会话列表原样带着 `chromeChat`，通信格式不用改；手机端的接入点如下。

| 文件 | 接入内容 |
| --- | --- |
| `session/types.ts` | `RemoteSession.chromeChat?: true` |
| `session/mobileHomeListCache.ts` | 冷启动缓存保留 `chromeChat` |
| `session/homeSections.ts` | 行类型 `chrome`；`HomeSectionOptions.groupChrome/chromeTitle`；`buildMainRows` 在 IM 分区之后调用 `partitionChromeItems`、用 `asChromeGroupRow(buildImGroupRow(...))` 生成分组行；按电脑分组的键和 `isFolderHomeRow` 加上 `chrome` |
| `session/HomeSurface.tsx` | `groupChrome` 状态、读写偏好、传给 `buildHomeSections`；分组行的 testID、读屏文案、`Chrome` 图标和 `showAll` |
| `session/homeChromeMenus.ts` | 分组菜单里的「Chrome」开关 `group.chrome` 和分组摘要 |
| `session/homeViewPreferenceStore.ts` | 偏好 `groupChrome`，默认开 |
| `session/sessionRemovalNavigation.ts` | 删除任务后找下一条时，`chrome` 分组按全部展开计算 |
| `i18n/locales/*/devices.json` | `list.a11y.chrome`、`list.menu.groupHint.chrome`、`list.menu.groupChrome`、`list.menu.chromeFolder` |
| `mcp-apps/ipc.ts` | `setPluginTaskCallRunner`：把回答按钮的执行器交给插件任务 |
| `cindy-brain/index.ts`、`shared/ghost.ts` | 插件读到的应用信息经 `withUserBubble` 带上 `userBubble` 与 `followUpBehavior`，启动时 `watchUserBubble` |
| `maker-ipc/pluginWriteAccessGate.ts` | 拒绝时带上 `reason`（`declined` / `pending` / `failed`）和 `remembered` |
| `maker-ipc/pluginCompanionHost.ts` | 会长期生效的允许，不放在侧边栏里直接确认 |
| `localDb/sessionListProjection.sql.ts` | `SESSION_LIST_IM_CHANNEL_SQL` 里带 `imProject` 的插件任务算 IM 时，排除 `plugin_id` 以 `__my-browser` 结尾的（侧边栏的项目对话不是 IM 任务）；两个测试的模拟表加了 `plugin_id` 列 |
| `renderer/i18n/locales/*/common.json` | `pluginCompanionAnswer.taskSource` 文案 |
| `cindy-brain/taskSlot.ts`、`shared/pluginTasks.ts` | `tasks.send` 多一个 `quotesEncoded`（只接受 `true`），能力声明多 `messageQuotes: true` 和 `messageQuotesInline: true`（后者表示引用可以夹在正文中间，旧版没有它时插件把引用放在最前）。支持 `sourceTitle: true` 的版本还接受可选的 `sourceTitle`（最多 80 个 UTF-16 码元），仅供自动起名使用。 |
| `cindy-brain/pluginTargetSlot.ts`、`shared/pluginTargets.ts` | `targets.send` 发给任务时也接受 `quotesEncoded`（只接受 `true`，计入请求指纹），能力声明多 `messageQuotes: true` 和 `messageQuotesInline: true`；`register.ts` 的投递实现同样用 `isPluginQuotedMessage` 复核，排队和插话两条路都带上。侧边栏接着聊已有任务时走这里 |
| 同上、`shared/ghostPageBridge.ts`、`maker-ipc/pluginTaskMedia*.ts` | 新增 `targets.readMedia`（能力声明 `taskMedia`）：只读插件能发消息的任务，只交出回答里显示过的媒体或用户随提问发送的 `cindy-media://` 图片；`tasks.readMedia` 同样接受后者 |
| `maker-ipc/pluginTaskService.ts` | `send` 把 `quotesEncoded` 计入请求指纹，带它时 `dispatch` 多传第 9 个参数 `{ quotesEncoded: true }`；可选的 `sourceTitle` 也计入指纹，仅传给起名逻辑，消息和上下文保持原样 |
| `maker-ipc/register.ts` | 插件任务 `dispatch` 用 `isPluginQuotedMessage` 复核后把 `quotesEncoded` 传给 `sendToSessionInternal`；`sendToSessionInternal` → `enqueueSendToSessionMessage` → `buildSessionControlInputItem` 把它写进保存的消息内容和 `chatMessage`（接线由 `pluginTaskQuotesWiring.guard.test.ts` 检查，它登记在 `scripts/test-workspaces.config.mjs` 的 guard 清单里） |
| `cindy-brain/taskSlot.ts`、`shared/pluginTasks.ts`、`shared/ghostPageBridge.ts` | 插件任务操作 `prewarm`（只接 `taskId`），加进 `PLUGIN_TASK_OPERATIONS` 和桥接的 `cindy.tasks` 列表 |
| `maker-ipc/pluginTaskService.ts` | `prewarm`：在任务队列里只做归属、状态和空闲检查，出队列后才调用 `deps.prewarm`（不能在队列里等发送锁，否则会和 `setTeamPlan` 互锁） |
| `maker-ipc/register.ts` | 插件任务依赖 `prewarm` 接到 `prewarmPluginTaskSession`；从数据库行构建创建参数后交给 `agentPrewarmer.request` |
| `maker-ipc/agentPrewarm.ts`、`localDb/ipc/createUserSession.ts`、`renderer/features/cc-agent/provisionalDraftTask.ts` | 跨电脑预热的判断改为从 `shared/agentDevicePrewarm.js` 导入 `isAgentDevicePrewarmEligible` |
| `maker-ipc/pluginTaskCore.ts` | 现有任务用量返回同任务的上下文计数与容量。优先使用成对的实时快照，其次是保存的快照。模型切换中不提供旧占比。底栏用 `recordedCosts` 读取已记录的费用，旧接口的美元估值保持原口径。导出 `readPluginSessionDailyTokens`、`readPluginSessionMessageRows`、`recordedSessionCosts` 供 `sessionRuntimeUsageSummary.ts` 复用。 |
| `maker-ipc/sessionControlService.ts`、`maker-ipc/register.ts`、`packages/lizi-mcps/src/xdt-helper/session_control.ts` | `get_session_runtime` 透出可选 `usage` 摘要（累计 Token、费用、上下文占用/窗口、总提问轮数），非活跃任务回退读数据库里的 `contextTokens`。 |
| `mcp-integrations/sessionQuota.ts` | `readSessionQuota` 透出当前绑定订阅账号的 `accountIdentity`（邮箱），供个人侧栏详情卡片展示。 |
| `shared/sessionUsageMoney.ts`、`main/usage/sessionEstimatedValue.ts` | 侧栏与 App 共用费用汇总和订阅估值逻辑。复用当前任务已有的消息查询，插件只收到分币种金额和估算标记。 |
| `renderer/lib/statusBarCards.ts`、`renderer/lib/compactQuotaCountdown.ts` | Chrome 通过 `scripts/vendor-stream.ts` 复用底栏的悬停时序和额度倒计时。 |
| `renderer/components/chat/autoFollowIntent.ts` | 侧栏引用桌面端的滚动方向判断、底部阈值和恢复跟随逻辑。上游修改后复测轻滚、内嵌滚动、长提问收起和新回复提示。 |
| `renderer/styles/generated/tokens.css`、`renderer/styles/globals.css`、`renderer/themes/builtin/cindy-{light,dark}.ts` | Chrome 的资源生成脚本同步默认 UI 与代码字体栈、中文字重、随包字体和内置浅色与深色主题。 |
| `renderer/components/chat/streamingReveal.ts` | 纯文本分段与节流逻辑放在同目录的 `streamingRevealBuffer.ts`，保留原有导出。Chrome 的 `scripts/vendor-stream.ts` 与 App 共用这段代码、分词淡入和阶段采样，更新后运行 `node scripts/build-vendor.mjs` |
| `renderer/components/chat/SelectionQuoteButton.tsx` | 取位、取字和长度上限改为从 `./selectionQuoteText` 导入（`getFloatingAnchor`、`getFloatingPosition`、`readQuoteText`、`limitQuoteText`、`trimQuoteNewlines`），组件里不再有这几段函数。上游改了这几段时，把改动搬进 `selectionQuoteText.ts`，再跑 `node scripts/build-vendor.mjs` |

## 已知冲突（2026-12-09 试合并上游时发现）

- `register.ts` 的插件写权限确认：上游把它从系统弹窗改成了 `confirmInWindow`。处理办法：保留上游的 `confirmInWindow`，用户取消时返回 `{ granted: false, reason: 'declined' }`。`__tests__/pluginWriteAccess.test.ts` 里的两处同类冲突按同样方式处理：期望值保留 `reason` 和 `remembered`。

## 合并后要跑的检查

```sh
cd apps/desktop
pnpm typecheck
npx vitest run src/main/mcp-integrations src/main/browser-extension \
  src/main/cindy-brain/__tests__/browserExtensionSlot.test.ts src/main/cindy-brain/__tests__/taskSlot.test.ts \
  src/main/maker-ipc/__tests__/pluginTask src/main/maker-ipc/__tests__/pluginWriteAccess.test.ts \
  src/renderer/__tests__/selectionQuoteUserMessage.test.ts src/main/cindy-brain/__tests__/taskSlotQuotes.test.ts \
  src/shared/__tests__/pluginMessageQuotes.test.ts src/main/maker-ipc/__tests__/pluginTaskQuotesWiring.guard.test.ts \
  src/main/maker-ipc/__tests__/agentPrewarm.test.ts src/renderer/features/cc-agent/__tests__/provisionalDraftTask.test.ts
cd ../mobile
npx vitest run src/__tests__/chromeHomeGroup.test.ts src/__tests__/homeChromeMenus.test.ts src/__tests__/homeViewPreferenceStore.test.ts
cd ../../plugins/cindy-chrome
node tests/engine.test.mjs
node tests/sidepanel.test.mjs   # 会先核对 extension/vendor 是否和桌面端解析源码一致
# 不一致时：node scripts/build-vendor.mjs
```

### 侧栏沿用原任务

- `shared/pluginTasks.ts`、`shared/ghostPageBridge.ts`、`main/cindy-brain/taskSlot.ts` 声明并校验 configureChat，要求任务及项目访问权限。
- `main/maker-ipc/pluginTaskService.ts` 复用任务归属与项目授权回执，设置更新期间阻止派发。register.ts 转接原生权限变更和项目移动，并在配置版本中包含项目归属。
- `main/mcp-integrations/moveSession.ts` 的宿主移动入口允许在写入前复核插件权限与任务版本。
