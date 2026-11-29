# Google AI Hub — macOS 菜单栏应用（开发者预览版）

> [!WARNING]
> **当前处于开发者预览阶段（未签名、未公证）**。
> 建议直接在本地从源码编译运行；预编译的 `google-ai-hub-macos-preview.zip` 仅供测试用途。
> 正式对外分发阶段将使用 Apple Developer ID Application 证书对 `.app` 与内嵌 `google-ai-hub-host` 二进制完成签名与 `notarytool` 公证，并在干净 macOS 机器上验证首次启动（不以 DMG / Homebrew / ad-hoc 签名替代 Gatekeeper 公证）。

## 源码本地构建（macOS 13+，仅需系统自带 Command Line Tools）

```bash
bash desktop/macos/build-macos.sh
open "desktop/macos/build/Google AI Hub.app"
```

## 应用更新

展开菜单栏看板时会静默检查 macOS 版本，底部「检查更新」可以手动查询。点击「下载并更新」会校验 ZIP 的 SHA-256 和 App 身份，原位替换并重新启动。新版打开失败时会尝试恢复旧版。现有 Chrome 桥接和本地快照继续使用。未公证的预览包仍可能被 macOS 阻止打开，可从发布页手动下载。

## 绑定 Chrome 扩展

1. 打开 Chrome 扩展 **Google AI Hub → 设置 → 桌面共享 → 点击「复制扩展 ID」**；
2. 点击菜单栏图标 → **绑定 Chrome**，粘贴 32 位扩展 ID 并点击 **注册本地桥接**（或运行 `bash bridge/macos/install-macos.sh`）；
3. 回到 Chrome 扩展设置开启 **桌面共享** 开关（仅在此刻按需申请 `nativeMessaging` 权限）。

## 跨平台快照路径约定（`schemaVersion: 1`）

- **macOS**：`~/Library/Application Support/GoogleAIHub/snapshot.json`（目录 `0700`，文件 `0600`）
- **Windows（后期预留）**：`%LOCALAPPDATA%\GoogleAIHub\snapshot.json`
