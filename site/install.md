# Google AI Hub 安装指南

> Chrome 扩展是核心，负责在本机采集、同步 Google AI 订阅用量。macOS 菜单栏 App 和 Antigravity（AGY）插件是可选的只读看板，共用 Chrome 扩展通过本地桥接写出的快照。

- 官网：https://kirktools.github.io/google-ai-hub/
- 源码：https://github.com/kirktools/google-ai-hub
- 三端已发布版本：https://kirktools.github.io/google-ai-hub/versions.json

## 给协助安装的 AI

- 用户只说「安装 Google AI Hub」时，默认只装 Chrome 扩展。仅在用户明确需要某个桌面看板时，才配置相应看板和桌面共享。
- 先确认是否已安装。更新解压版 Chrome 扩展时沿用当前加载目录，保留扩展 ID 和本地设置。首次解压到用户可写、会长期保留的目录。下载仅使用上述项目的 GitHub 发布附件。
- 能操作本机文件时可准备安装文件。能操作当前桌面时可协助导航和选目录。遇到浏览器或系统要求用户确认，指出当前界面的按钮和应选目录，让用户亲自完成。只能聊天时，按以下步骤逐步说明。
- 使用当前已登录 Google 的 Chrome 配置文件。用户自行登录和授权。安装无需让用户提供密码、Cookie、Token、API Key 或快照内容。按系统提示处理应用打开确认，保留系统和浏览器的安全设置。

## 1. Chrome 扩展

1. 下载 https://github.com/kirktools/google-ai-hub/releases/latest/download/google-ai-hub-chrome.zip 。预构建包无需 Node.js。手动核查时，发布附件 SHA256SUMS.txt 可用于验证 ZIP。
2. 解压后定位直接包含 manifest.json 的文件夹。若已加载该扩展，更新后回到原扩展卡片点「重新加载」，不要移除再安装。
3. 在用户实际使用的 Chrome 配置文件中打开 chrome://extensions/ 。首次安装时开启「开发者模式」，点击「加载已解压的扩展程序」，选择上一步的文件夹。受限时告诉用户这个文件夹的完整路径及下一次点击的位置。
4. 确认 Google AI Hub 已启用。点击工具栏的扩展图标打开看板，等待同步，或手动点「一键同步」。仅使用 Chrome 时到此即可。

## 2. macOS 菜单栏 App（可选，macOS 13+）

1. 从版本清单的 macos.releaseUrl 找到对应 Release，下载其 google-ai-hub-macos.dmg。macos.downloadUrl 指向供应用内更新的 ZIP。
2. 打开 DMG，把 Google AI Hub 拖到「应用程序」，再从那里启动。若系统要求确认打开，请把操作交给用户。App 入口在屏幕右上方菜单栏。
3. 已能读取当前扩展的快照时，直接查看用量。首次绑定或切换扩展副本时，在正在使用的 Chrome 扩展中打开「设置与备份 → 桌面共享 → 绑定到 Mac」，在 App 弹窗确认即完成桥接注册。同一 macOS 用户的本地桥接一次绑定一个扩展 ID。从新扩展发起绑定时，App 会询问是否更换。
4. 回到发起绑定的 Chrome 扩展，首次开启「桌面共享」时由用户确认可选权限；已开启则点击「发布快照」。如果显示旧配置占用，由用户确认后选择「设为当前唯一发布配置」。检查连接状态和桌面看板更新时间。

旧版扩展若没有「绑定到 Mac」，可在 Chrome 复制扩展 ID，粘贴到 App 的「绑定 Chrome」页面，再点「注册本地桥接」。已有其他绑定时先移除，手动输入框才会出现。移除会停止发布新快照，桌面看板仍可显示上次保存的用量。

## 3. Antigravity（AGY）插件（可选）

### 请 AI 助手协助安装 AGY

可在官网复制专用指令。 [在官网复制 AGY 安装指令](https://kirktools.github.io/google-ai-hub/#agy-ai-install)

给协助安装的 AI：

- 用户只选 AGY 时，先检查 Chrome 扩展和 AGY 是否已安装。已有扩展沿用当前加载目录和 ID；已有桥接时复用，不用安装 macOS 菜单栏 App。不重置现有绑定或快照。
- 从版本清单读取 `agyPlugin.downloadUrl` 和 `sha256`，核对下载来自项目 GitHub Release，校验 ZIP 后再解压。若清单不可用，从项目 Releases 找最新的 `agy-v*` 正式版本，用同一 Release 的 `SHA256SUMS.txt` 校验 `google-ai-hub-agy-plugin.zip`。首次手动安装按下方目录结构放置。已有 AGY 插件时先确认实际安装位置及来源，沿用原安装方式，避免多个副本。
- 能访问本机时可协助准备并安装插件；只能聊天时，给出具体的下载项、解压目录和按钮路径。Chrome 权限、macOS 打开程序及绑定确认由用户操作。最后检查 AGY 显示真实快照与更新时间。

### 手动安装与绑定

1. 从版本清单的 agyPlugin.releaseUrl 下载 google-ai-hub-agy-plugin.zip 并解压。用支持 MCP Apps 的 Antigravity App（v2.34.0 或更高版本）。插件通过 node 启动，Antigravity App 可使用内置的 Node.js。
2. 首次手动安装时，把包含 `plugin.json` 的完整解压目录放到 `~/.gemini/config/plugins/google-ai-hub/`。在 macOS 可用访达的「前往文件夹」（⌘⇧G）打开 `~/.gemini/config/`，按需创建下级目录。`plugin.json` 和 `mcp_config.json` 应直接位于 `google-ai-hub/` 下。放好后用 ⌘Q 完全退出并重新打开 Antigravity。若已安装 Antigravity CLI，也可运行 `agy plugin install "<直接包含 plugin.json 的解压目录>"`。已有同名插件时先核对实际安装位置，避免留下两个副本。
3. **全页**：在 Antigravity App 左侧「Plugins」点「Google AI Hub」。带有品牌图标配置的版本会在左栏入口和右侧面板标签显示项目图标。
4. **右侧面板**：打开一条对话，点右上角的侧面板按钮（Side panel）。面板展开后，点其顶部「＋」，再从「Plugins」选择「Google AI Hub」。
5. 菜单里看不到插件时，退出并重新打开 Antigravity App，再到「Customizations → Installed → Google AI Hub → MCP」检查插件是否启用、服务是否已连接。
6. 使用相同系统用户时，已有 Chrome 本地快照就能直接读取。若未生成且 AGY 显示尚未绑定，先点「连接 Chrome」。在原生弹窗中粘贴从 Chrome「设置与备份 → 桌面共享」复制的扩展 ID，再确认注册。已经通过菜单栏 App 注册过的用户可直接复用。回到 Chrome 开启「桌面共享」，已开启时点「发布快照」。如果提示其他 Chrome 配置占用发布权，请在你想使用的扩展里确认「设为当前唯一发布配置」。面板中的「重新读取」只会重载快照。要刷新额度，在 Chrome 扩展同步。

如果点击「连接 Chrome」后 macOS 提示阻止打开内置程序，请查看系统提示。AGY 的「管理绑定」可以更换或移除绑定。操作影响两个看板，卸载任意一个看板时，共用的桥接和快照会保留。

## 验收

- Chrome：扩展卡片已启用，打开看板确认出现同步结果。
- macOS 或 AGY：打开所选看板，确认读到真实快照并查看更新时间。只汇报已验证的步骤；任何需用户点击的操作，请明确说出界面、按钮和目录。
