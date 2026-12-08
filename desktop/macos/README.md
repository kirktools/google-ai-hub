# Google AI Hub — macOS 菜单栏应用

<div align="center">
  <img src="../../docs/media/desktop-macos-showcase.png" alt="Google AI Hub macOS 菜单栏应用预览" width="100%" />
</div>

> [!WARNING]
> 下载包使用 ad-hoc 签名。首次打开或更新后，macOS 可能要求在「隐私与安全性」确认打开。

## 安装

从 [GitHub Releases](https://github.com/kirktools/google-ai-hub/releases) 下载 macOS 版本的 `google-ai-hub-macos.dmg`。打开磁盘映像，将「Google AI Hub」拖到「应用程序」，再从「应用程序」打开。

打开后，点击屏幕右上方菜单栏中的 AI Hub 图标查看面板。作为菜单栏应用，它不会在 Dock 中常驻。

## 本机 `agy` CLI 优先数据源与呼吸提示

- **优先本机 `agy usage --json`**：菜单栏 App 默认优先通过受信任路径下的本机 `agy` CLI 读取 Antigravity 实时额度（每 30 分钟后台自动刷新一次，可在面板内开关或手动点「同步 agy」），其余 6 个平台继续合并显示 Chrome 扩展推送的本地快照。未安装 `agy`、未登录或查询失败时自动无缝兜底回 Chrome 快照；即使尚未绑定 Chrome 也可独立展示本机 Antigravity 额度。
- **状态栏呼吸提示**：配合新版 AGY 插件的生命周期钩子（`PreInvocation` / `PostToolUse` / `Stop`），当 Antigravity 正在运行或消耗额度时，菜单栏左侧四芒星会平滑呼吸闪烁，面板内同步显示「AGY 运行中 / 消耗中」标识；对话结束后自动停止呼吸并在后台静默刷新一次额度。

## 源码本地构建（macOS 13+，仅需系统自带 Command Line Tools）

```bash
bash desktop/macos/build-macos.sh
open "desktop/macos/build/Google AI Hub.app"
```

## 应用更新

展开菜单栏看板时会静默检查 macOS 版本，底部「检查更新」可以手动查询。点击「下载并更新」会校验 ZIP 的 SHA-256 和 App 身份，原位替换并重新启动。新版打开失败时会尝试恢复旧版。现有 Chrome 桥接和本地快照继续使用。如果 macOS 阻止打开新版，可从发布页手动下载并按系统提示操作。

## 绑定 Chrome 扩展

1. 在当前使用的 Chrome 扩展中打开 **设置与备份 → 桌面共享 → 绑定到 Mac**。
2. 在菜单栏 App 的确认窗口核对扩展 ID，确认后即完成桥接注册。
3. 回到同一个 Chrome 扩展，首次使用请开启 **桌面共享** 并授予 Chrome 请求的权限。已开启时点击 **发布快照**。如果显示旧配置占用，确认切换后点 **设为当前唯一发布配置**。

本地桥接一次只绑定一个 Chrome 扩展 ID。App 和 AGY 共用同一份注册与快照，先在哪一端绑定都可以。卸载任意一个看板会保留共用桥接。从新扩展发起绑定后，App 会请你确认是否更换。也可在「绑定 Chrome」核对已注册 ID 或移除绑定。移除会停止发布新快照，并保留上次保存的用量。旧版扩展若没有「绑定到 Mac」，可在 Chrome 复制扩展 ID，粘贴到 App 的「绑定 Chrome」页面，再点「注册本地桥接」。如果 App 已绑定其他 ID，先移除原绑定，手动输入框才会出现。

绑定链接只携带扩展 ID。App 在确认前不会写入桥接配置，确认后只允许这个 ID 通过本地桥接发布快照。Chrome 的桌面共享权限由用户独立开启。

## 跨平台快照路径约定（`schemaVersion: 1`）

- **macOS**：`~/Library/Application Support/GoogleAIHub/snapshot.json`（目录 `0700`，文件 `0600`）
- **Windows（后期预留）**：`%LOCALAPPDATA%\GoogleAIHub\snapshot.json`
