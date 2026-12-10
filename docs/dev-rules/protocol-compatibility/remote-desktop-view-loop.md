# 远程桌面互看环路

> 通用规则与 Review 清单见[跨端协议兼容](../protocol-compatibility.md)；本文件只记录这一项能力的协议约定。

两台电脑互看整屏（A 看 B，B 再看 A），或更长的环（A→B→C→A）时，每台的画面里都有看对方的
查看窗口，画面无限嵌套，两端编码器被拖垮（上游 makecindy/cindy#11506）。

`start` / `heartbeat` 增加可选 `viewedBy?: string[]`：正在直接或经他机查看请求方整屏的
电脑，各取一个不透明令牌（`sha256("cindy-remote-desktop-view\0" + deviceId)` 前 32 位小写十六进制），
最多 16 个，去重。令牌只用于让被控端判断「里面有没有我」，不暴露设备 id。格式不符返回
`INVALID_REQUEST`。只有整桌面连接携带；代输入窗口与设备画面不显示查看窗口，不参与判断。

被控端在两种情况下返回 `DESKTOP_VIEW_LOOP`：请求方正是本机正在查看（或正在连接）整屏的电脑；
或 `viewedBy` 里有本机令牌。`start` 时拒绝发租约；`heartbeat` 时（环由后建立的一段闭合，
链信息随心跳刷新到达）结束该租约，停止原因记为 `view-loop`。控制端发起前先用本机被查看链
自检，命中同样返回该错误，不发请求；macOS 不再为这种目标打开系统屏幕共享，改用 Cindy 查看器说明原因。
控制端把 `DESKTOP_VIEW_LOOP` 视为终态（`viewLoop` 文案），不自动重连。

旧被控端忽略 `viewedBy`；旧控制端不发 `viewedBy`，新被控端仍按「请求方是我正在看的电脑」
拦住两台互看。手机不会被查看，因此不发也不会收到该错误。字段走现有请求解析与鉴权，
官方与自建 relay 均透明转发，不增加通道、服务端状态或协议版本。

macOS 系统屏幕共享不经 Cindy 租约。Mac 发起整屏查看时在 `capabilities`（系统入口）或
`start`（Cindy 查看器）里附带可选的 `nativeViewerAddresses`，最多 16 个地址令牌
（规范化 IP 后取 `sha256("cindy-system-screen-sharing\0" + address)` 的前 32 位）。
被控 Mac 仅在授权检查通过后，读取系统 Screen Sharing 查看器已建立的 TCP 5900 出站连接，
用**目的地址**匹配令牌。标准与高性能模式都保留此控制连接。反向系统查看预检在
`capabilities` 响应里返回 `viewLoop: true`，查看端不开系统窗口，改走会显示
`DESKTOP_VIEW_LOOP` 的 Cindy 查看器。同一对设备同时发起系统查看时，尚在准备的系统连接
也参加已有的「本机正在查看请求方」检查。

这个匹配在对端 Mac 能识别请求方地址时处理双机环路，没有新增调用、心跳、轮询或中转字段。
旧端忽略新增字段，直接在系统应用发起的反向连接不经过 Cindy 预检。系统连接不传播长链；
已有的 `viewedBy` 长链检测仍由 Cindy 查看器维护。
