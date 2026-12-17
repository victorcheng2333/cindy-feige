@AGENTS.md

## fork 约定：Cindy for Chrome · Feige 更新后立即生效

- 安装或更新 Feige 插件（`ghost_forge_install`）后，不等扩展空闲时自己重载。马上用浏览器工具的 `status` 核对 `clients[].version` 是否已是新的扩展版本。
- 版本没变时，先确认 Chrome 里没有正在跑的浏览器任务，然后直接重载：用 `osascript` 新开一个 Chrome 窗口打开 `chrome://extensions/?id=knfakggmjekikpoimajlfaklaghmmdnd`，用电脑控制点详情页的「Reload」，再用 `status` 确认版本已更新，最后关掉这个窗口。
- 有任务在跑时先告诉用户，由用户决定是否立刻重载。
