# Google AI Hub — Antigravity (AGY) MCP App 插件

本地用量只读的 Antigravity MCP App 插件，支持：
- **左侧导航栏全页入口（`global`）**
- **右侧边栏入口（`aux_pane`）**

## 安装与首次使用

需要协助时，可在官网复制提示词，让 AI 按顺序检查安装、绑定及真实快照。 [在官网复制 AGY 安装指令](https://kirktools.github.io/google-ai-hub/#agy-ai-install)

1. 在 [官网的 AGY 版本下载入口](https://kirktools.github.io/google-ai-hub/#desktop-agy) 下载并解压 `google-ai-hub-agy-plugin.zip`。看板运行在支持 MCP Apps 的 Antigravity App 中，插件通过 `node` 启动，Antigravity App 可使用内置的 Node.js。
2. 首次手动安装时，将完整解压目录放到 `~/.gemini/config/plugins/google-ai-hub/`，确保 `plugin.json` 和 `mcp_config.json` 直接位于 `google-ai-hub/` 下。用 ⌘Q 完全退出并重新打开 Antigravity。若已安装 CLI，也可用 `agy plugin install "<直接包含 plugin.json 的解压目录>"`。更新时先核对已有安装位置和来源，沿用原安装方式。
3. 在 Antigravity App 左侧 **Plugins → Google AI Hub** 可打开全页看板。想边聊天边看时，先打开一条对话，点击右上角的 **侧面板（Side panel）** 按钮，再在面板顶部点 **＋ → Plugins → Google AI Hub**。安装后找不到入口时，退出并重新打开 Antigravity App。
4. 已有 Chrome 快照时，AGY 会直接读取。首次在 macOS 配置时，在 AGY 看板点「连接 Chrome」，按原生弹窗提示粘贴并确认当前扩展 ID。回到 Chrome 开启「桌面共享」，已开启时点「发布快照」。菜单栏 App 可选，装了也会复用同一份绑定。

带有 `logo` 配置的插件在 Antigravity App 左侧「Plugins」列表和右侧面板标签都可显示 Google AI Hub 品牌图标。图标来自插件清单引用的 `assets/logo.svg`。

移除 AGY 插件或菜单栏 App 后，共用的 Chrome 桥接和快照会保留。若想停止向两个看板发布快照，在 AGY 的「管理绑定」或 App 的「绑定 Chrome」里明确移除绑定。

## 安全与边界说明
1. `open_google_ai_hub` 入口工具仅返回最小状态 `{ ok: true }`，**不会把额度明细写入聊天上下文或模型工具结果**；
2. 面板「重新读取」按钮**只重读本地 `snapshot.json`**，不反向触发 Chrome 采集；
3. `visibility: ["app"]` 仅作为 UI 提示，**不作为安全边界**（AGY CLI 会忽略此字段），因此本地快照本身严格执行字段白名单（绝不含邮箱、备注、URL、凭据）。

## 验证步骤
1. 开发时可设置 `GOOGLE_AI_HUB_MOCK=1`，然后依次验证 `global` 入口与 `aux_pane` 侧边栏渲染；
2. 验证真实用量时，正常启动插件，在 Chrome 开启「桌面共享」或点击「发布快照」，再回 AGY 点「重新读取」。

## 插件更新

打开看板时会静默检查 AGY 版本，也可以点「检查更新」。发现新版后可下载 ZIP、查看发布说明或复制包含 SHA-256 的 AI 更新指令。按原有安装方式更新 AGY 插件并重新打开看板。
