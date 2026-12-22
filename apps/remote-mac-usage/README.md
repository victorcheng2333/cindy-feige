# 猫猫 Mac

独立的 macOS 菜单栏应用，直接查看同一 Cindy 账号下所有在线电脑的 Claude / Antigravity / Codex 订阅额度，自动按账号去重。当前版本 0.3.0（Rust / Tauri 2 + `WKWebView` 原生构建）。
当前 Mac 不需要运行 Cindy；提供额度的电脑需要运行 Cindy、在线并允许相应远程访问。
中国大陆版，独立 Bundle ID `com.chengfei.quotacat.cn`。

「猫猫替换包」更新此独立应用。替换时备份旧版，保留原登录与设备筛选，核对新版实际运行。
涉及远程取数时，同时核对提供数据的 Cindy 接口。

## 使用

打开「猫猫.app」，用与远端电脑相同的 Cindy 账号登录。企业 SSO 默认标识为 `xd`，可修改。
登录后直接进入按账号去重后的订阅额度总览，不再区分电脑或供应商；卡片固定按 Claude → Antigravity → Codex 排序，
同类型内按账号邮箱稳定排序。同一订阅账号在多台在线电脑或不同供应商下出现时自动合并为一张卡片（Claude 按邮箱与跨机指纹，
Codex 按跨机账号键 `codexAccountDisplayKey` / 邮箱，Antigravity 按 Google 邮箱并扫描独立 `antigravity-*` 来源），
自动取有效且最新的读数并补齐缺失的邮箱与套餐名。
每张卡片顶部显示品牌图标、名称、套餐名（对齐 Cindy 套餐规则）与右上角单卡刷新按钮，下方展示账号邮箱；
额度行采用紧凑单行「周期 / 模型 · 剩余重置倒计时 · 细进度条 · 剩余百分比」，悬停倒计时可查看本地具体重置时间。
点击单卡刷新会优先向宿主电脑发送 `refreshUsageAccountId` 强制刷新该账号（兼容旧版 Cindy 自动回退普通读取，
主电脑不可用时自动切换至同账号其他在线电脑）。顶部左侧刷新全部，右侧「完成」收起窗口。

关闭窗口会保留菜单栏猫猫图标，点击即可再次打开；右键菜单可刷新或退出应用。
窗口显示时再次单击图标隐藏，不依赖点击时的焦点状态；窗口隐藏或已最小化时，点击图标恢复并唤到前台。
点击窗口外使其失焦时自动收起；点击菜单栏图标仍按显隐切换。双击最终保持窗口打开。唤起复用现有页面并先显示，再异步刷新额度。
窗口打开时每 30 秒刷新，隐藏后停止定时刷新，再次打开立即刷新。未启用系统通知或自动启动。
离线、远程连接未开放和读取失败分别显示，不把失败当成 0%。超过重置时间的旧额度显示等待刷新。
两端额度列表均排除 `quota-cat-` 身份的猫猫 Mac 查看端；真实电脑仍保留离线／未开放状态，
不会因为电脑恰好也叫「猫猫 Mac」而隐藏。
猫猫向同账号上报的名字为「猫猫 · 本机电脑名」（取系统电脑名称，取不到退回主机名，最长 64 字符；
都取不到时仍为「猫猫 Mac」），多台猫猫在设备列表里可区分。Cindy 的连接拓扑不显示猫猫查看端，设备列表保留。
设备筛选支持多选，可连续勾选多台电脑；选择「全部电脑」或取消最后一个勾选时恢复全部。
多选结果与电脑排列顺序按登录账号记住，重启后恢复；兼容旧版单选记录，不改变登录信息。
拖动额度列表中电脑名称左侧的手柄排序，也可聚焦手柄后按上下方向键；筛选列表同步使用这个顺序，
切换筛选不会重置排序，新出现的电脑排在末尾。离线电脑保留选中状态，已从目录移除的电脑从
选择中剔除，全部所选电脑都被移除时回到全部。100% 余量但来源未给重置时间时明确显示当前未使用、未返回时间，
不据此断言计时已启动或补造五小时后的时间。

支持企业入口选择、SSO 账号选择、SSO 追加验证码，以及手机号／邮箱验证码登录。
人机验证与额外手机号／邮箱绑定暂不支持，服务端要求时会提示；需要先在 Cindy 完成绑定。
企业授权使用系统浏览器，PKCE verifier 与独立轮询密钥只在主进程内存中保存，取消／超时丢弃迟到结果。

## 开发与构建

在仓库根目录安装依赖后：

```sh
pnpm --dir apps/remote-mac-usage start
pnpm --dir apps/remote-mac-usage demo
pnpm --dir apps/remote-mac-usage test:rust
pnpm --dir apps/remote-mac-usage test
pnpm --dir apps/remote-mac-usage typecheck
pnpm --dir apps/remote-mac-usage verify:ui
pnpm --dir apps/remote-mac-usage package
```

默认 `start`、`demo`、`package` 已切换为 `src-tauri/` 下的 Rust（Tauri 2 + `WKWebView`）原生外壳，
直接内嵌 `dist-tauri/` 前端产物（复用 `src/renderer.ts` 与 `src/style.css`）；旧 Electron 入口仍保留在
`start:electron` / `demo:electron` / `package:electron` 供回退与 Playwright UI 回归（`verify:ui`）使用。

`package` 生成当前 Mac 架构的 `.app`（约 5.1 MB）和 ZIP（约 1.9 MB），使用本机 Developer ID Application
证书与 hardened runtime 严格签名校验后压缩。没有合适证书时拒绝交付未签名包，不做 Apple 公证。
输出为 `out/quota-cat-cn-<arch>-developer-id.zip`，旁边 JSON 记录签名身份与 SHA256。

## 数据与协议边界

- 登录状态：`~/Library/Application Support/QuotaCatCN/session.enc`，钥匙串身份为 `QuotaCatCN Safe Storage`
  （账号键 `QuotaCatCN Key`），Rust 版直接兼容读写原 Electron `safeStorage` 的 OSCrypt `v10` 密文格式，升级或
  回退无需重新登录；不可用时不降级明文。串行原子写入，退出登录删除，解密失败保留原文件并提示。设备随机标识存同目录 `device-id`。
- 设备筛选与供应商开关：同目录 `view.json`，仅含账号归属 ID、所选设备 ID 列表、排序 ID 列表与已关闭的供应商 ID 列表，串行原子写入，
  退出登录清除，不保存令牌、额度数值或电脑名称，不跨账号恢复。
- 不读取 Cindy 的 userData、登录文件或 Claude / ChatGPT 凭证。Renderer 不接收 token 或授权 ticket。
  只暴露固定登录／查看命令，Main 校验参数和窗口来源；页面无 Node、无网络能力，导航和下载关闭。
- 复用 `@cindy/auth-client`、`@cindy/device-link` 与共享 Codex 限额桶选择逻辑，沿用现有加密 invoke 协议，不修改服务端或中转。
  额度查询仅使用 `maker:provider:list`、`maker:usage:claude-subscription`、`maker:usage:codex-rate-limits`、`maker:usage:antigravity-subscription`，
  以及账号池的只读 `maker:subscription-accounts`（仅 `action: read`，与 Cindy 手机端读远端账号池相同）。
  账号池读取只对供应商列表标为账号池的 Claude／OpenAI 来源和内置 Agy 发起；读到两个及以上账号时替代该来源的
  单份读取，否则退回原读取。不发送任何写操作。
  内置 Claude / OpenAI 卡片使用既有 `default-subscription-account` 可选作用域，读取默认账号自身额度；
  暂停任务分配不影响查看，不借用账号池中其他账号的额度。旧 Cindy 忽略附加作用域，仍读取原默认账号。
  独立账号必须收到匹配的 providerId；旧端忽略账号参数时不借用默认账号额度。
- 使用既有后台 link 能力，远端未确认支持时关闭该 peer 并提示更新，不降级为前台控制。
  这里的只读是客户端功能范围，Cindy 登录本身不等于服务端签发了只读权限。
- 故障半径：单账号失败仅影响该账号；单电脑失败不重启共享 relay，不影响其他电脑；
  退出／换登录身份才停止整个客户端。传输重连复用既有 DeviceLinkClient，不重放写操作。
- 不持久化额度历史、日志或完整网络响应。演示使用虚构数据；`--demo` 使用独立临时 profile，退出后回收。

## 验证记录

- 2026-12-21 / 0.3.0：大改版为按账号去重的极简卡片界面（移除电脑筛选、排序与供应商开关，仅保留 Claude / Antigravity / Codex 三类订阅）。
  自动汇总所有在线电脑上的订阅账号并按跨机身份去重合并、取最新有效读数，卡片顶部展示品牌图标、名称、套餐和单卡刷新按钮，标题下方展示订阅账号邮箱，
  额度行改为紧凑单行「周期 / 模型 · 倒计时 · 细进度条 · 剩余百分比」。
  同步补齐 Cindy 端两处向后兼容增强：允许同账号设备在 `maker:subscription-accounts` 的 `read` 中传 `refreshUsageAccountId` 强制刷新单个账号（覆盖 Claude / OpenAI / Agy 账号池，旧版 Cindy 自动回退），并在旧 `maker:usage:antigravity-subscription` 响应中补齐可选 `plan` 字段。
  Cindy 定向单测 146 项、桌面端分片 typecheck、Mac 猫猫 Rust 26 项、TS 48 项、类型检查、文档契约 16 项与 Playwright 11 项视觉回归（深浅色 468px/390px、边缘状态、登录页均已目检，零溢出、零对比度失败）通过。Developer ID 签名与严格校验通过，已备份旧版至 `/Applications/猫猫.backup-20261221-235503.app` 并替换 `/Applications/猫猫.app`，安装二进制与签名包 SHA256 一致，登录态保留并已启动运行。

- 2026-12-20 / 0.2.0：优化刷新速度：启动恢复登录后提前预刷新；存在已选设备时只刷新所选电脑（切换筛选选中未读电脑时自动补刷），
  去除 3 台一批的同步阻塞改为并发上限 6；复用已建立的远端后台连接（不再每次刷新先断开重连，遇到断链错误自动重连重试一次，
  远端主动断开时立即结束在途请求避免空等超时）；同设备内各供应商与 Agy 并发读取（修复 Rust 惰性 Future 串行等待），
  单账号账号池已带有效额度时直接复用、免发二次额度请求；`list_devices` 与中转连接并行。iOS 猫猫同步优化为多供应商与 Agy 并发读取及长连接复用。
  核实 Mac 与 iOS 猫猫源码早在 `7464234417` 已移除 Cursor（另清掉本地旧截图 `qa/dark-cursor-details.png`）。
  Rust 24 项、Mac TS 48 项、iOS TS 44 项、两端类型检查与文档契约 16 项通过。Developer ID 签名与严格校验通过，
  已备份旧版至 `/Applications/猫猫.backup-20261220-155505.app` 并替换 `/Applications/猫猫.app`，安装二进制与签名包 SHA256 一致，登录与 `view.json` 保留。

- 2026-12-08 / 0.2.0：按用户要求新增逐个供应商开关。关闭的供应商记在 `view.json`（旧文件缺字段时视为全部打开，不影响原筛选与排序），
  刷新时跳过它的远端读取，界面也不再显示；至少保留一个打开。Rust 19 项、TS 45 项、类型检查与 Electron 界面回归 23 项通过，
  新增深浅色与 390px 窄窗下的开关面板截图并已目检。未改 Cindy 端、wire 协议或中转。Developer ID 签名与严格校验通过，
  已备份旧版至 `/Applications/猫猫.backup-20261208-124854.app` 并替换，安装二进制与签名包一致；新版启动后自动解密并刷新登录，
  原 `view.json` 未变。
  同日追加：供应商面板列出各供应商的账户，多台电脑合并去重；Rust 19 项、TS 46 项与界面回归 25 项通过，账户列表深浅色截图已目检。
  已再次备份（`/Applications/猫猫.backup-20261208-125511.app`）并替换，安装二进制与签名包一致，登录与 `view.json` 保留。
  同日再追加：套餐名改按 Cindy 规则、单账号也显示邮箱；Rust 21 项、TS 47 项通过。界面回归在用户使用电脑期间多次因窗口失焦
  截图超时，未完整跑完（布局与对比度检查已在中途通过），已目检卡片邮箱截图。备份 `/Applications/猫猫.backup-20261208-130816.app` 后替换，登录与 `view.json` 保留。
  随后补上没有账号池的独立账号的邮箱（取自供应商列表），Rust 21 项通过；备份 `/Applications/猫猫.backup-20261208-131305.app` 后替换，
  安装二进制与签名包一致，登录与 `view.json` 保留。

- 2026-12-07 / 0.2.0：用户反馈账号池里只看得到一个账号。改为对账号池读取整池、按账号显示，覆盖 Claude／OpenAI
  账号池与内置 Agy 账号池（Cindy 5833186ba3），跳过已并入账号池的旧来源；旧版 Cindy 或单账号时退回原读取。
  新增回归经生产刷新路径，用旧逻辑复现失败、修复后通过；Rust 16 项、TS 42 项与类型检查通过。
  未改 Cindy 端、wire 协议或中转，`maker:subscription-accounts` 已在远程只读允许清单中。

- 2026-11-16 / 0.2.0：修复打包脚本忽略 `CARGO_TARGET_DIR`、从默认目录复制旧二进制的问题；
  改为读取本次 Cargo 构建返回的 executable 路径，未返回时拒绝打包，兼容重定向与构建目标配置。
  同时修复 Rust 可靠传输重连后沿用旧接收序号，以及解包握手回复后将
  已交付序号回退的问题，避免后续额度回复被误丢或等待不存在的前序消息。两项最小回归
  均先复现失败再修复通过；握手后按对方能力选择传输，保留仅支持后台读取的旧端兼容性。
  Rust 14 项、TS 41 项与类型检查通过，共享 Device Link 1306 项、
  自建中转 50 项及 2 项真实互通检查通过。未新增 wire 字段，中转仍按原有协议透明路由，
  无需升级。Developer ID 签名、严格校验及 ZIP 校验通过，已备份并替换本机独立猫猫，保留
  原登录与设备筛选。同一生产取数代码实读远端额度，连续两次重连结果一致；
  修正打包路径后核对安装二进制与签名包一致，用户确认卡片恢复。最终画面由用户确认，
  未将程序取数成功作为界面目检证据。

- 2026-11-12 / 0.2.0：独立猫猫主进程、认证、Device Link 协议与安全存储切换为纯 Rust（Tauri 2 + `WKWebView`），
  沿用 `com.chengfei.quotacat.cn`、`~/Library/Application Support/QuotaCatCN` 与 `QuotaCatCN Safe Storage`
  钥匙串身份，实现 Chromium OSCrypt `v10` 密文双向兼容以无缝保留原登录、设备筛选与排序。`.app` 体积由 276 MB
  降至 5.1 MB，签名 ZIP 由 113 MB 降至 1.9 MB。10 项 Rust 单测、39 项 TS 单测、类型检查和文档检查通过；
  Developer ID 签名及严格校验通过，已备份旧版至 `/Applications/猫猫.backup-20261112-172609.app` 并替换
  `/Applications/猫猫.app`，实测新版进程正常驻留、原登录自动解密刷新并连上远端 Device Link。

- 2026-11-11 / 0.1.9：默认账号额度查询补齐已有的账号作用域，修复远端暂停分配后卡片为空的问题；
  独立连接的查询方式不变，不增加请求次数。回归先复现默认 Claude / OpenAI 的空额度，再验证修复；
  39 项单测、类型检查和文档检查通过。Developer ID 签名及 ZIP 完整性校验通过，
  已替换本机独立猫猫并保留原登录、设备筛选与旧版备份，实测已能显示暂停分配账号的真实周额度。

- 多选与排序：35 项单测、类型检查和 15 项 Electron 检查通过；覆盖多选恢复、旧单选记录兼容、
  账号隔离、选择／排序并发保存、刷新移除电脑时的迟到保存、离线及移除、真实拖放与键盘排序及刷新后焦点保留。深浅色及 390px 窄窗检查通过，
  两种模式的多选截图均已目检。本次验证使用独立演示 profile，未替换本机安装版。

- 2026-11-02 / 0.1.6：窗口失焦后自动收起，菜单栏图标上的点击交由显隐切换处理；
  延后到原生焦点／最小化状态更新后判定，避免打断最小化。类型检查、29 项单测及
  12 项 Electron 检查通过；回归覆盖窗口外失焦、图标点击前失焦和最小化恢复。

- 2026-11-02 / 0.1.5：按用户要求，窗口可见时单击菜单栏图标即隐藏，包括点击时已失焦的情况；
  替代 0.1.4 的失焦窗口唤起规则。29 项单测、类型检查与 12 项 Electron 检查通过，
  显隐回归使用真实窗口和生产 Tray handler，不再注入焦点判据。
- 2026-10-31 / 0.1.4：旧版已复现后台可见窗口首次托盘点击反而隐藏；修复后通过同一
  真实 Tray handler 回归，并覆盖隐藏恢复、双击与 macOS 最小化恢复。前台隐藏分支的自动化
  检查注入焦点判据，其余显隐及最小化使用真实窗口；没有将测试入口加入打包应用。
- 0.1.4：29 项单测、类型检查及 12 项 Electron 检查通过（含原有深浅色截图和对比度检查）。

- 定向单测覆盖登录与存储、查看端过滤，以及菜单栏奇数尺寸产生半像素坐标的回归；类型检查与构建通过。
- 实际 Electron 窗口：浅色／深色、468px／390px 截图与文字对比度检查通过；
  筛选、展开、键盘焦点、演示进入／退出和隐藏／复用窗口通过。证据生成于忽略目录 `qa/`。
- Developer ID 签名正式包已在本机启动，实际窗口已显示同账号多台电脑上的 Claude / ChatGPT 真实额度。
  登录由用户完成；已正常退出 0.1.0 后启动 0.1.1，原登录自动恢复，并重新读取真实额度。
- 0.1.3 已实机选择 M5 电脑、完整退出并重新打开，恢复原登录和 M5 筛选；菜单栏定位路径也已实测。
- Gatekeeper 评估结果为 `Unnotarized Developer ID`：签名有效，但未做 Apple 公证，因此系统仍可能要求 Open Anyway。
- `xd` 的 desktop SSO 发现请求已实测返回「心动公司」、一个入口、`cn` 区域。
- 提交工作区的全仓 `check:test-hygiene` 被既有 `newMakerDraft.test.ts` 阻断（56 次 resetModules，
  基线允许 54）；本次未修改该测试或基线。两端独立 App 的定向测试与类型检查通过。
- 当前界面为中文，未实现五语言；不影响原 Cindy 的界面或语言配置。

猫咪图标复用本仓 iOS 独立 App 的原创 SVG（`apps/remote-ios-usage/assets/icon.svg`，
源 blob `852bf2f5e8726ad1efc8eae38e82f6056472ef08`）。两端保留相同的独立资源副本。
