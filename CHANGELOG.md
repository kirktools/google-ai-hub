# 更新记录

## v1.2.4

- 商店版定时检查更新并支持手动检查与空闲自动重载

## v1.2.3

- 适配 Antigravity 新版 Usage 页面并兼容旧版

## v1.2.2

- address PR #9 review feedback across extension, agy-plugin, and macOS
- circuit-break background tab sync when proxy/Google is unreachable and double first backoff interval
- add exponential backoff when offline and stop polling on plugin close (#8)

## v1.2.1

- 反向拉取本机 agy-usage.json，Antigravity 同步复用本地额度缓存

## v1.2.0

- 扩展界面、桌面端面板与官网全面升级为 Apple 风格视觉，并同步更新双语预览素材。
- 支持 Chrome 应用商店唯一扩展 ID 自动绑定，macOS 菜单栏与 AGY 插件无需手动输入扩展 ID 即可完成连接，重装扩展后可自动恢复绑定；商店版自动隐藏 GitHub 手动更新提示。
- 修复后台同步在并发写入或异常中断后可能卡死的问题，支持自动自愈恢复同步。
- 修复过期快照跨过重置窗口后用量节奏与倒计时失真的问题，并排除 AI Studio 已失效的赠金条目。
- 接入 Chrome 应用商店 API v2 自动发布流程与产物校验。

## v1.1.0

- 上架 Chrome 应用商店并更名为 Quota Hub for Google AI
- 全链路支持中英文自动适配并新增英文 README

## v1.0.10

- Chrome 扩展可从「设置与备份 → 桌面共享」发起「绑定到 Mac」。在菜单栏 App 确认后，回到 Chrome 开启桌面共享或发布快照。
- macOS 菜单栏 App 和 AGY 插件都能发起绑定，并复用同一份本地桥接和快照。只用 AGY 时，可在看板中连接 Chrome。
- Chrome 弹窗的日月按钮点击一次即可切换浅色或深色。设置仍可选「跟随系统」。
- 冷却倒计时只更新标题区，减少滚动和同步动画期间的重复渲染。

## v1.0.9

- 新增「用量节奏」提示。进度条会标出按重置周期推算的用量基准，并显示当前预留或透支的比例。可以在设置里关闭提示。
- 发现新版本时，点看板头部的版本徽标即可查看说明、下载安装包或复制 AI 更新指令。
- Chrome 扩展新增可选的桌面共享，可将脱敏后的用量快照提供给 macOS 菜单栏和 Antigravity 看板。两个客户端使用独立安装包。
- Chrome 更新检查读取官网的分端版本清单，并按固定文件名识别 Chrome 安装包。
