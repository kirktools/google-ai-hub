# Google AI Hub 安装指南

> Chrome 扩展负责在本机采集、同步 Google AI 订阅全部 7 个平台的用量。macOS 菜单栏 App 和 Antigravity（AGY）插件是可选桌面看板：支持优先通过本机 `agy usage --json` 实时读取 Antigravity 额度（30 分钟自动刷新 + 钩子呼吸提示），并与 Chrome 扩展通过本地桥接写出的快照合并展示其余 6 个平台。

- 官网：https://kirktools.github.io/google-ai-hub/
- Chrome 应用商店（推荐）：https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg
- 源码：https://github.com/kirktools/google-ai-hub
- 三端已发布版本：https://kirktools.github.io/google-ai-hub/versions.json

## 给协助安装的 AI

- 用户只说「安装 Google AI Hub」时，默认只装 Chrome 扩展，且**优先引导用户从 Chrome 应用商店一键安装**（`https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg`，自动更新且扩展 ID 固定）。仅在无法访问商店或用户明确需要离线/开发版时，才使用 GitHub Releases ZIP。仅在用户明确需要某个桌面看板时，才配置相应看板和桌面共享。
- 先确认是否已安装。更新解压版 Chrome 扩展时沿用当前加载目录，保留扩展 ID 和本地设置。首次解压到用户可写、会长期保留的目录。下载仅使用上述项目的 GitHub 发布附件。
- 能操作本机文件时可准备安装文件。能操作当前桌面时可协助导航和选目录。遇到浏览器或系统要求用户确认，指出当前界面的按钮和应选目录，让用户亲自完成。只能聊天时，按以下步骤逐步说明。
- 使用当前已登录 Google 的 Chrome 配置文件。用户自行登录和授权。安装无需让用户提供密码、Cookie、Token、API Key 或快照内容。按系统提示处理应用打开确认，保留系统和浏览器的安全设置。

## 1. Chrome 扩展

### 方式一：Chrome 应用商店一键安装（推荐）

1. 在已登录 Google 账号的 Chrome（或 Edge / Arc / Brave）中打开 [Chrome 应用商店页面](https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg)。
2. 点击「添加至 Chrome」完成安装（后续版本由商店自动更新，官方扩展 ID 固定为 `pcikojpobkohmeahagbdimhofmcddbbg`）。
3. 点击工具栏中的 Quota Hub / Google AI Hub 图标打开看板，等待首次自动同步或手动点「一键同步」。仅使用 Chrome 时到此即可。

### 方式二：GitHub Releases 离线包（备用 / 开发者）

1. 下载 https://github.com/kirktools/google-ai-hub/releases/latest/download/google-ai-hub-chrome.zip 。预构建包无需 Node.js。手动核查时，发布附件 SHA256SUMS.txt 可用于验证 ZIP。
2. 解压后定位直接包含 manifest.json 的文件夹。若已加载该扩展，更新后回到原扩展卡片点「重新加载」，不要移除再安装。
3. 在用户实际使用的 Chrome 配置文件中打开 chrome://extensions/ 。首次安装时开启「开发者模式」，点击「加载已解压的扩展程序」，选择上一步的文件夹。受限时告诉用户这个文件夹的完整路径及下一次点击的位置。
4. 确认 Google AI Hub 已启用。点击工具栏的扩展图标打开看板，等待同步，或手动点「一键同步」。仅使用 Chrome 时到此即可。

## 2. macOS 菜单栏 App（可选，macOS 13+）

1. 从版本清单的 macos.releaseUrl 找到对应 Release，下载其 google-ai-hub-macos.dmg。macos.downloadUrl 指向供应用内更新的 ZIP。
2. 打开 DMG，把 Google AI Hub 拖到「应用程序」，再从那里启动。若系统要求确认打开，请把操作交给用户。App 入口在屏幕右上方菜单栏。
3. **商店版扩展免配置绑定（桌面共享目前仅支持 Google Chrome）**：扩展本身可在 Chrome / Edge / Arc / Brave 独立使用；若在 **Google Chrome** 中安装应用商店正式版（`pcikojpobkohmeahagbdimhofmcddbbg`），macOS 菜单栏 App 首次启动即会自动完成本地桥接绑定（也可在 App 的「绑定 Chrome」页一键绑定）。若使用本地解压/开发版扩展，在正在使用的 Chrome 扩展中打开「设置与备份 → 桌面共享 → 绑定到 Mac」，在 App 弹窗确认即可切换绑定。同一 macOS 用户的本地桥接一次绑定一个扩展 ID。
4. 回到 Chrome 扩展，首次开启「桌面共享」时由用户确认可选权限；已开启则点击「发布快照」。如果显示旧配置占用，由用户确认后选择「设为当前唯一发布配置」。检查连接状态和桌面看板更新时间。

旧版或本地解压版扩展也可以复制扩展 ID，粘贴到 App 的「绑定 Chrome」页面手动注册。已有其他绑定时先移除，或直接点击「切换为 Chrome 应用商店正式版」。移除会停止发布新快照，桌面看板仍可显示上次保存的用量。

## 3. Antigravity（AGY）插件（可选）

### 一键安装与更新

在终端执行以下命令即可从 GitHub 直接安装（更新时重新执行同一条命令即可）：

```bash
agy plugin install https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin
```

1. 安装完成后，用 ⌘Q 完全退出并重新打开 Antigravity App（需支持 MCP Apps 的 Antigravity App v2.34.0+）。
2. **全页**：在 Antigravity App 左侧「Plugins」点「Google AI Hub」。
3. **右侧面板**：打开一条对话，点右上角的侧面板按钮（Side panel），再点顶部「＋ → Plugins → Google AI Hub」。
4. 菜单里看不到插件时，退出并重新打开 Antigravity App，再到「Customizations → Installed → Google AI Hub → MCP」检查插件是否启用、服务是否已连接。
5. 开箱即可通过本机 `agy` CLI 查看 Antigravity 实时额度与运行态呼吸提示；若还想在同一看板合并查看其余 6 个 Google AI 平台，安装 Chrome 扩展并通过 macOS 菜单栏 App 完成一次桌面共享绑定即可共用同一份本地快照。

> 需要 AI 协助安装时，可在官网复制一键指令：[在官网复制 AGY 安装指令](https://kirktools.github.io/google-ai-hub/#agy-ai-install)。

## 验收

- Chrome：扩展卡片已启用，打开看板确认出现同步结果。
- macOS 或 AGY：打开所选看板，确认读到真实快照并查看更新时间。只汇报已验证的步骤；任何需用户点击的操作，请明确说出界面、按钮和目录。
