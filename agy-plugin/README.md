# Google AI Hub — Antigravity (AGY) MCP App 插件

纯只读 Antigravity MCP App 插件，支持：
- **左侧导航栏全页入口（`global`）**
- **右侧边栏入口（`aux_pane`）**

## 安全与边界说明
1. `open_google_ai_hub` 入口工具仅返回最小状态 `{ ok: true }`，**不会把额度明细写入聊天上下文或模型工具结果**；
2. 面板「重新读取」按钮**只重读本地 `snapshot.json`**，不反向触发 Chrome 采集；
3. `visibility: ["app"]` 仅作为 UI 提示，**不作为安全边界**（AGY CLI 会忽略此字段），因此本地快照本身严格执行字段白名单（绝不含邮箱、备注、URL、凭据）。

## 验证步骤
1. 先设置 `GOOGLE_AI_HUB_MOCK=1`（或在面板顶部切换「模拟数据」），依次验证 `global` 入口与 `aux_pane` 侧边栏渲染；
2. 确认 Chrome 扩展开启「桌面共享」并同步一次后，切换「真实快照」即可实时读取本地 `snapshot.json`。

## 插件更新

打开看板时会静默检查 AGY 版本，也可以点「检查更新」。发现新版后可下载 ZIP、查看发布说明或复制包含 SHA-256 的 AI 更新指令。按原有安装方式更新 AGY 插件并重新打开看板。
