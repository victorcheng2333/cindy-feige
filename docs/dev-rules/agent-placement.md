# 任务所在电脑与 Agent 运行位置

> **状态**：权威开发规则（authoritative）
> **读取时机**：判断某个引擎（Harness）在某个任务里能否选用、切换引擎时决定 Agent 在哪台电脑运行、接入新的
> 只能本机运行的引擎，或修改 `agentDeviceId`／`remoteHostId` 的使用方式之前
> **适用路径**：`packages/maker-shared/src/agentPlacement.ts`、`apps/desktop/src/main/maker-ipc/sessionAgentSwitch*`、`apps/desktop/src/main/localDb/ipc/antigravityTaskCreation.ts`、`apps/desktop/src/renderer/components/new-chat/{ChatInput,ModelSelector}.tsx`、`apps/mobile/src/session/{sessionAgentSwitch,sessionSelectableAgents}*`、`apps/mobile/app/sessions/**`、`packages/maker-core/src/agents/antigravity/**`

一个任务涉及几台电脑，各自含义不同。把「Agent 在哪运行」当成「任务在哪」，会把本该可用的
引擎拦掉（2026-11-21，Agy 在三处出现同一错误，见文末）。

## 四个位置概念

| 概念 | 字段 | 含义 | 不能用来 |
| --- | --- | --- | --- |
| 任务所在电脑 | 任务行所在的 Cindy | 持有任务记录、项目文件，命令在这里执行 | — |
| SSH 远端 | `sessions.remoteHostId` | 任务本身在 SSH 主机上，工作目录是远端路径 | — |
| Agent 运行位置 | `sessions.agentDeviceId` | 当前 Claude Code／Codex／Pi 的 Agent 借用同账号另一台电脑或分享来的供应商运行；任务、文件、命令仍在任务所在电脑。`NULL` = Agent 在任务所在电脑 | 判断任务位置；判断只能本机运行的引擎是否可用 |
| 被控电脑 | Desktop `deviceLinkDeviceId`、Mobile 目标设备 | 控制端正在操作的那台电脑；它的任务就在它上面 | 当成 Agent 运行位置 |

旧文档里的「执行电脑」有时指被控电脑，有时指 Agent 运行位置。新写的说明用上表四个名字，
不再单独使用「执行电脑」。

## 只能在任务所在电脑运行的引擎

若接入只能依赖任务所在电脑的 CLI、订阅和进程组运行的引擎，名单和判断只有一个正本：`packages/maker-shared/src/agentPlacement.ts`
（`TASK_COMPUTER_ONLY_AGENT_KINDS`、`runsOnTaskComputerOnly`、`canHandOffToTaskComputerOnlyEngine`）。当前 Cursor 引擎已于 2026-11-26 彻底移除；Agy 已支持在同账号自己的其他电脑上经钩子限制与隧道 `cindy_exec` 远程运行，但不开放给供应商分享的受邀者或供应商组。

### Agy 远程运行：默认 agent + 钩子（2026-12-01 起）

远程任务要求 Agent 所在电脑的 agy ≥ 1.5.19，更旧的版本直接拒绝并提示升级（本 fork 不保留旧版兼容）。
原因是 agy 1.5.17 起自定义 `--agent` 的会话按约 4 倍速度消耗 Gemini 额度（上游 issue #1890，属设计行为；
官方 Antigravity 插件实测同一任务在默认 agent 下约用三分之一额度），所以不再用受限的 `cindy-remote`
agent，改为默认 agent，在每次启动的私有目录 `.agents/hooks.json` 里用钩子把它关在任务边界内
（`packages/maker-core/src/agents/antigravity/remote-workspace.ts`）。2026-12-01 用真实 agy 1.5.20 实测：

- `PreToolUse` 钩子输出 `{"decision":"deny"}` 时，工具在执行前被拒；ACP 先报 `in_progress`、约 45 毫秒后
  报 `failed`（“tool call denied by pre-tool hook”），新会话和恢复的会话都生效。钩子命令只 `cat` 本次启动
  写下的固定文件，文件不在时命令失败，工具同样被拒；不输出任何内容的钩子会放行，所以不能用空输出。
- matcher 是 RE2 全名匹配，命中「除本任务隧道 MCP 工具（`mcp_<server>_<tool>`，agy 1.5.20 保留服务名里的
  连字符）和允许名单之外的一切」，因此 agy 以后新增的工具默认被拒。允许名单
  （`ANTIGRAVITY_REMOTE_ALLOWED_NATIVE_TOOLS`）只有 `search_web`、`update_steps`、`update_focus`、
  `exit_plan_mode`、`ask_question`、`schedule` 这几个不碰本机的 agy 自带工具；子 Agent、工作流、swarm、
  browser 都被拒（它们会带 agy 默认的本地工具，且自身的工具调用不经过 ACP 上报）。
- 钩子是否加载用 `PreInvocation` 钩子确认：它在每次调用模型前运行，新会话和恢复的会话都会触发，留下
  标记文件；`SessionStart` 只在新会话触发，`UserPromptSubmit` 在 ACP 下不触发，都不能用。模型的第一条
  输出（或第一次审批请求）出现时没有标记，任务立即停止（`AcpSession.verifyFirstModelOutput`）。
- `--gemini_dir` 是 Cindy 每个任务自己的状态目录，用户 `~/.gemini` 里的全局 MCP、插件和自定义 agent 不会
  加载，不需要像插件那样另建私有 Gemini 目录。
- 给模型的远程说明经 ACP `systemPrompt` 追加（`buildAntigravityRemoteInstructions`），替代本机任务的
  终端沙箱说明。

最后一道防线保留在 ACP 中继（`createAntigravityRemoteWorkspaceGuard`）：被钩子拒绝的本地工具只显示为失败、
不停任务（默认 agent 下模型能看到自带工具，偶尔会尝试）；本地工具或允许名单外的工具报告 `completed`
（说明它真的执行了）时停止任务（`acp-remote-tool-blocked`）；对它们的审批请求一律拒绝。
回归见 `remote-workspace.test.ts`。

故障半径三问（钩子未加载即停）：① 证据是本次启动的 `PreInvocation` 标记在模型输出时不存在；② 只停这一个
远程任务的本次运行，下一次发送重新启动并重新写钩子；③ `remote-workspace.test.ts`「stops the task at the
first model output when agy did not load the hooks」覆盖，去掉检查时该用例失败。

### Agy 远程运行：MCP 提前握手

agy 只给会话的 MCP 服务 5 秒建立连接，超时的服务不交给模型。2026-12-01 实测 agy 1.5.20 建会话时先做自己的
准备，再串行完成每个服务的握手（server/discover、initialize、notifications/initialized、两次 GET、tools/list），
每次往返延迟 0.7 秒时建会话多出约 5–6 秒；远程任务的每次往返都要跨设备，链路慢时 `cindy_exec` 会缺席。
因此 `AntigravityAgent.startSession` 一确定隧道服务就开始替 agy 握手（`mcp-warmup.ts`，移植自官方插件），
`session/new`／恢复会话等握手完成（最多 20 秒）后才发出，agy 连的是本机中转：握手请求由中转直接用缓存答复，
其余请求（含 tools/call）原样转发到同一个 MCP 会话。参数与 agy 不一致、凭证不同或预热失败时一律退回 agy 直连
原地址；agy 未接手的预热会话在任务结束时关闭。中转只监听 127.0.0.1、路径带随机段，只预热本机回环地址上的服务。
配合输入时预热，慢链路下既不丢工具，用户也基本感觉不到等待。回归见 `mcp-warmup.test.ts` 与
`remote-workspace.test.ts`。

Desktop 新建页里 Agy 的权限按 Agent 运行位置分两份记：在任务所在电脑运行用 `permissionMode`（默认
Auto），借用另一台电脑时用 `remotePermissionMode`（默认完全访问），各自保留用户的显式选择；读取走
`draftVendorPrefs`，其他引擎不分。原因是 agy 1.5.14 在多数会话里对每次 MCP 工具调用先跑自带的 Sonar
小模型评估（`sir_flash_lite`，约 1.7 秒；换权限档与 `PreToolUse` 钩子都关不掉，自带文件工具不跑），远程
再叠加任务所在电脑上的 Auto 审核明显变慢（2026-11-23 实测）。这是本 fork 的取舍；agy 提供可信 MCP
跳过检查时重新评估。Mobile 新建任务未跟随。回归见 `newMakerDraft.test.ts`。

- **能否切换只看任务位置和角色**：SSH 任务、Orca 角色或远端 Lead／Worker 关联、非 Desktop
  来源（评审、IM 等）不能切；`agentDeviceId` 不参与判断，不得再作为拒绝条件加回去。
- **目标位置固定为任务所在电脑**：切换到这类引擎时，目的地 `agentDeviceId` 一律为 `null`，
  请求里带了其他设备 id 也忽略（Desktop `sessionAgentSwitchHandler.ts`）。控制端选择时同样
  忽略借用目录的设备（Mobile `selectUnifiedComposerModel`），让切换意图明确写入 `null`。
- **交接方式**：跨引擎切换用 Cindy 的对话记录交接，不搬 Agent 运行位置上的原生会话记录；
  只有同引擎换电脑才搬原生记录（`fromDbKind === toDbKind`）。
- **仍然要拦的情况**：控制端正在操作另一台电脑时，本机界面不提供这类引擎（由被控电脑自己
  的能力决定）；这类引擎自己的任务不能被搬到别的电脑。

## 接入新引擎时

1. 新引擎只能在任务所在电脑运行时，加入 `TASK_COMPUTER_ONLY_AGENT_KINDS`，不要另写一份
   `agent === 'xxx'` 的位置判断。
2. Desktop 切换处理和 Mobile 选择器复用上面的函数。Desktop 输入框的可选引擎列表
   （`ChatInput.tsx`）目前直接按 `deviceLinkDeviceId`、`remoteHostId` 与 Orca 字段判断，
   新增引擎时保持同一组条件，不加 `agentDeviceId`。
3. 测试至少覆盖：`agentDeviceId` 有值的本机任务可以切过去，切换后 `agentDeviceId` 为 `null`；
   SSH 任务不能切。参考 `agentPlacement.test.ts`、`sessionAgentSwitchHandler.test.ts` 与
   Mobile `modelPickerHarnessSwitch.test.ts`。

## 历史

2026-11-21：任务「评审acp迁移过程」在本机运行，Claude Agent 借用了另一台设备共享的来源。
Agy 接入时照抄了「没有 `agentDeviceId` 才可用」的条件，Mobile 选择器、Desktop 输入框和
Desktop 切换处理三处都把它拦下，手机上无法切到 Agy。Cursor 早已按任务位置判断，没有这个问题。
修复后三处与 Cursor 一致，并把名单和判断收进 `agentPlacement.ts`。
