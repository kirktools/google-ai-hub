# Google AI Hub — Antigravity (AGY) MCP App 插件

<div align="center">
  <img src="../docs/media/desktop-agy-showcase.png" alt="Google AI Hub Antigravity 插件全页与侧边栏预览" width="100%" />
</div>

Google AI 订阅权益与额度汇总的 Antigravity MCP App 插件，支持：
- **左侧导航栏全页入口（`global`）** 与 **右侧边栏入口（`aux_pane`）**
- **优先本机 `agy usage --json` 数据源**：Antigravity 卡片优先直接读取本机 `agy` CLI 实时额度（默认 30 分钟后台刷新），未安装或未登录时自动兜底回 Chrome 快照
- **生命周期钩子（`hooks.json`）**：`PreInvocation` / `PostToolUse` 实时上报运行态（面板与 macOS 菜单栏状态栏同步呼吸提示），`Stop` 结束时异步防抖触发一次额度同步，不阻塞对话
- **双源合并**：其余 6 个 Google AI 平台继续读取 Chrome 扩展推送的本地快照；未绑定 Chrome 时也可独立查看本机 Antigravity 额度

## 安装与更新

一条命令直接从 GitHub 安装（更新时重新执行同一条命令即可）：

```bash
agy plugin install https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin
```

安装完成后重启 Antigravity App（或新开会话）即可使用：
- **全页看板**：左侧 **Plugins → Google AI Hub**
- **侧边栏看板**：打开一条对话，点击右上角 **侧面板（Side panel）→ ＋ → Plugins → Google AI Hub**

> **提示**：开箱即可通过本机 `agy` CLI 查看 Antigravity 实时额度与运行态呼吸提示；若还想在同一看板合并查看其余 6 个 Google AI 平台（Google One / AI Studio / Flow / Colab / Gemini / NotebookLM），在 **Google Chrome**（桌面共享目前仅支持 Google Chrome）安装 [Chrome 应用商店版扩展](https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg)后，在 AGY 看板点击「连接 Chrome → 一键绑定商店版」（或启动 macOS 菜单栏 App 自动绑定），并在 Chrome 扩展开启「桌面共享」即可共用同一份本地快照。

## 安全与边界说明
1. `open_google_ai_hub` 入口工具仅返回最小状态 `{ ok: true }`，**不会把额度明细写入聊天上下文或模型工具结果**；
2. 本机 `agy usage --json` 调用仅查找固定受信任绝对路径，使用参数数组执行（无 shell 拼接）、单飞锁与 30 秒超时强杀，且丢弃 `stderr` 仅按白名单解析 `stdout` JSON；
3. 生命周期钩子仅记录不透明的 `conversationId` 与时间戳（10 分钟自动过期），绝不读取或存储用户输入、工作区路径或日志内容；
4. `visibility: ["app"]` 仅作为 UI 提示，**不作为安全边界**（AGY CLI 会忽略此字段），因此本地快照与缓存严格执行字段白名单（绝不含邮箱、备注、URL、凭据）。

## 开发与验证
1. 校验清单与钩子：`agy plugin validate --strict ./agy-plugin`；
2. 预览 UI 渲染：设置 `GOOGLE_AI_HUB_MOCK=1`，验证 `global` 入口与 `aux_pane` 侧边栏；
3. 真实用量验证：正常启动插件即可通过本机 `agy` 查看 Antigravity 额度，在 Chrome 开启「桌面共享」后可查看全部 7 个平台合并结果。
