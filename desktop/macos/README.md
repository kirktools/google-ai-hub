# Google AI Hub — macOS 菜单栏应用

> [!WARNING]
> 下载包使用 ad-hoc 签名。首次打开或更新后，macOS 可能要求在「隐私与安全性」确认打开。

## 安装

从 [GitHub Releases](https://github.com/kirktools/google-ai-hub/releases) 下载 macOS 版本的 `google-ai-hub-macos.dmg`。打开磁盘映像，将「Google AI Hub」拖到「应用程序」，再从「应用程序」打开。

打开后，点击屏幕右上方菜单栏中的 AI Hub 图标查看面板。作为菜单栏应用，它不会在 Dock 中常驻。

## 源码本地构建（macOS 13+，仅需系统自带 Command Line Tools）

```bash
bash desktop/macos/build-macos.sh
open "desktop/macos/build/Google AI Hub.app"
```

## 应用更新

展开菜单栏看板时会静默检查 macOS 版本，底部「检查更新」可以手动查询。点击「下载并更新」会校验 ZIP 的 SHA-256 和 App 身份，原位替换并重新启动。新版打开失败时会尝试恢复旧版。现有 Chrome 桥接和本地快照继续使用。如果 macOS 阻止打开新版，可从发布页手动下载并按系统提示操作。

## 绑定 Chrome 扩展

1. 打开 Chrome 扩展 **Google AI Hub → 设置 → 桌面共享 → 点击「复制扩展 ID」**；
2. 点击菜单栏图标 → **绑定 Chrome**，粘贴 32 位扩展 ID 并点击 **注册本地桥接**（或运行 `bash bridge/macos/install-macos.sh`）；
3. 回到 Chrome 扩展设置开启 **桌面共享** 开关（仅在此刻按需申请 `nativeMessaging` 权限）。

## 跨平台快照路径约定（`schemaVersion: 1`）

- **macOS**：`~/Library/Application Support/GoogleAIHub/snapshot.json`（目录 `0700`，文件 `0600`）
- **Windows（后期预留）**：`%LOCALAPPDATA%\GoogleAIHub\snapshot.json`
