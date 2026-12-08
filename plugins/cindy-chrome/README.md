# Cindy Chrome 个人定制版

基于插件市场的 Cindy Chrome 0.4.99 改出的本地版本（插件 0.4.106，随包 Chrome 扩展 0.4.79），在 Cindy 里以本地开发副本（`local`）安装，Chrome 以开发者模式加载随包扩展。

## 相对市场版的改动

- **远程模型**：侧边栏和插件设置都能选同账号其他电脑上的模型（例如远程 Claude），选择器按「供应商 · 电脑名」分组，按钮上带电脑名标签。
- **任务引擎并发**：按任务加锁，不再用一条全局队列；状态放在内存里，串行落盘。不同页面、不同翻译通道并行，同一视频的字幕仍按顺序翻。
- **网页翻译**：最多三路并行，待译段落先显示加载条，失败批次自动重试，连续失败才报错。
- **侧边栏对话不丢**：提问后切换标签页，回答在后台继续生成，切回原网页即可看到；对话和草稿存在浏览器会话里，关掉再打开侧边栏仍在，提问途中关闭侧边栏时问题会放回输入框；关闭网页后对应对话自动清除。
- **侧边栏问答**：单独一条队列，不被翻译和字幕挡住；等待时显示准备、排队、思考等阶段；没单独选模型时显示实际使用的模型名。问答任务和翻译一样作为后台任务运行，不进任务列表，也不推送通知。
- **翻译模型设置**：侧边栏设置和插件设置页都能直接选翻译和字幕用的模型，含远程模型。
- **错误提示**：补充「需要更新 Cindy」，远程模型不可用时提示去检查对应电脑。

## 目录

- `plugin/`：插件源码，也就是 Forge 安装用的目录（含 `ghost.json` 和随包扩展 `extension/`）。
- `tests/engine.test.mjs`：任务引擎测试，用模拟的 Cindy 任务覆盖并行、旧状态迁移、切换页面、取消、问答与翻译分开、问答转后台。
- `tests/sidepanel.test.mjs`：侧边栏测试，在无头 Chrome 里用模拟的扩展接口加载真实的侧边栏代码，覆盖提问中切换标签页、切回看到回答、关掉重开恢复对话和草稿、关闭网页清除对话。
- `scripts/restore-native-host.sh`：恢复原生消息程序。

## 使用

1. 恢复原生程序：`./scripts/restore-native-host.sh`。这六个平台的二进制约 39 MB，来自上游、不进版本库，脚本从本机已安装的 Cindy Chrome 里复制，所以需要先从插件市场装过一次。
2. 安装到 Cindy：在 Cindy 里让 Agent 用 Forge 安装 `plugin/` 目录。Cindy 不允许用本地包覆盖市场版，只能装成本地副本。
3. 切换浏览器连接：在 Cindy「设置 → 插件」里打开本地版 Cindy Chrome，点「使用此浏览器扩展」并确认。
4. 加载扩展：Chrome 扩展管理页打开开发者模式，「Load unpacked」选择已安装插件目录下的 `extension/`，路径形如 `~/Library/Application Support/Cindy/owners/<id>/cindy-brain/_ns/local/my-browser/extension`。加载后的扩展 ID 是开发版的 `knfakgg…`，然后停用商店版。
5. 之后每次更新，如果改了 `extension/`，要在 Chrome 扩展管理页点一次「重新加载」。

运行测试：`node tests/engine.test.mjs`、`node tests/sidepanel.test.mjs`（后者需要本机有 Chrome 或 Playwright 的 chrome-headless-shell，也可用 `CHROME_BIN` 指定）

## 宿主约束

Cindy 客户端会按固定白名单重新校验扩展发来的请求，不认识的请求类型会被拒绝，未知字段会被丢掉，所以下面三类信息都放进宿主已接受的字段里传：

- 网页翻译的通道号拼进 `view`，形如 `tab:<id>:lane<n>`。
- 翻译模型的读写借用 `models` 请求的 `context` 字段。
- 远程设备编码进 `providerId`，形如 `remote~<设备 ID>~<供应商 ID>`，由插件还原成 `agentDeviceId`。

Cindy 以后如果收紧这些校验，这里要跟着调整。
