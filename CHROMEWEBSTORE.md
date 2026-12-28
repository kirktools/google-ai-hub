# Chrome Web Store Listing — Quota Hub for Google AI

> Last Updated: 2026-12-09

## Store Listing (English — Default `en`)

**Extension Name** [REQUIRED]
Quota Hub for Google AI

**Short Description** [REQUIRED] (125 / 132 chars)
Local-first dashboard for Google AI plans & quotas. Auto-detects tier, one-click silent sync, zero credentials, zero uploads.

**Detailed Description** [REQUIRED]
```
Track all your Google AI subscription benefits, credits, and reset timers in one clean local dashboard.

Disclaimer: Quota Hub for Google AI is an independent, open-source project and is not affiliated with or endorsed by Google LLC.

FEATURES
• Unified 7-Platform Overview — View remaining quotas across Google One storage & AI credits, Google Cloud / AI Studio billing credits, Flow, Colab compute units, Gemini, NotebookLM, and Antigravity in one popup.
• Automatic Plan Detection — Automatically recognizes your Google AI Plus, Pro, or Ultra tier.
• One-Click Silent Sync — Refreshes your remaining balances using your existing Chrome session without asking for passwords, cookies, or API keys.
• Reset Countdown & Anti-Waste Reminders — Highlights 5-hour windows, weekly limits, and monthly reset dates so you never let credits expire unused.
• Scheduled Background Refresh — Optionally refresh your quota overview automatically at your chosen hourly interval.
• Bilingual & Theme Aware — Supports English and Simplified Chinese with both dark and light modes.

HOW TO USE
1. Sign in to your Google account in Chrome as usual.
2. Click the Quota Hub icon in your Chrome toolbar.
3. Click "Sync All" to fetch your latest plan tier and remaining quotas.
4. Click any platform card to jump directly to its official page, or adjust sync interval and theme in Settings.

PRIVACY
Quota Hub for Google AI runs 100% locally in your browser. It never asks for passwords, cookies, or API keys, never collects analytics, and never uploads your account or usage data to any external server. You can clear all locally saved snapshots anytime in Settings.

PERMISSIONS
• Access to 11 specific Google AI domains — Used solely to read your visible plan tier and remaining quota numbers when you sync. The extension never accesses any other websites.
• Tabs & scheduled refresh — Used to reuse open Google AI tabs or briefly open temporary background tabs during sync, then close them automatically.
• Optional local desktop companion — Off by default. Only enabled if you explicitly connect the optional macOS menu bar companion app on your own computer.

SUPPORT
Open source under the MIT License. Found a bug or have a suggestion? Open an issue at https://github.com/kirktools/google-ai-hub/issues

Version 1.0.10 — Full English and Simplified Chinese support, Chrome Web Store auto-update compatibility, and trademark-safe naming.
```

---

## Store Listing (Simplified Chinese — `zh_CN`)

**扩展名称**
Quota Hub for Google AI — 权益与用量看板

**简短描述** (54 / 132 字符)
纯本地运行的 Google AI 订阅权益与余量汇总看板，自动识别套餐、一键静默同步，零账号密码输入、零数据上传。

**详细介绍**
```
把分散在各处的 Google AI 订阅权益、剩余额度与重置倒计时，收进一个清爽的本地看板。

免责声明：Quota Hub for Google AI 是独立开源项目，与 Google LLC 无官方关联。

核心功能
• 7 大平台一屏汇总 — 集中查看 Google One 存储与 AI 点数、Google Cloud / AI Studio 赠金、Flow、Colab 计算单元、Gemini、NotebookLM 与 Antigravity 余量。
• 自动识别套餐等级 — 自动识别你的 Google AI Plus / Pro / Ultra 订阅套餐。
• 一键静默同步 — 直接复用 Chrome 当前登录态刷新余量，无需输入任何密码、Cookie 或 API Key。
• 重置倒计时与防浪费提醒 — 清晰展示 5 小时窗口、每周限额与月底重置倒计时，避免额度过期清零。
• 定时本地刷新 — 可按自定义小时周期自动刷新余量快照。
• 中英文自动适配与深浅主题 — 自动跟随浏览器语言，支持浅色与深色模式。

使用方法
1. 在 Chrome 中保持你的 Google 账号处于正常登录状态。
2. 点击浏览器工具栏中的 Quota Hub 图标。
3. 点击「一键同步」即可自动获取最新套餐与各平台余量。
4. 点击卡片可直达对应平台官网，或在设置中调整同步周期、主题与清空本地缓存。

隐私与安全
本扩展完全在你的浏览器本地运行，不读取密码或 Cookie，不含任何统计追踪，绝不向任何第三方服务器上传你的账号或用量数据。你可随时在设置中一键清空所有本地缓存。

支持与反馈
开源免费（MIT 协议）。遇到问题或有建议请前往：https://github.com/kirktools/google-ai-hub/issues
```

---

## Dashboard Fields (Store Listing & Privacy Practices)

**Category** [REQUIRED]
Productivity

**Primary Language** [REQUIRED]
English

**Single Purpose** [REQUIRED]
Displays a local dashboard summarizing the user's Google AI subscription benefits and remaining usage quotas across supported Google AI services.

**Are you using Remote code?** [REQUIRED]
No, I am not using Remote code

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `public/icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 RGB PNG | ✅ Ready | `store-assets/screenshot-1-overview-1280x800.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 RGB PNG | ✅ Ready | `store-assets/screenshot-2-dark-en-1280x800.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 RGB PNG | ✅ Ready | `store-assets/screenshot-3-light-zh-1280x800.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 RGB PNG | ✅ Ready | `store-assets/promo-small-440x280.png` |

---

## Permissions Justification (Copy-Paste to CWS Privacy Tab)

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Stores the user's synced quota snapshots, detected subscription tier, and UI preferences (theme, language, auto-sync interval) locally in `chrome.storage.local`. No data is synced to external servers. |
| `tabs` | permissions | During a user-triggered or scheduled sync, queries existing tabs matching the 11 supported Google AI URLs to reuse them, or opens a temporary background tab to read the user's quota page and automatically closes that tab once reading finishes. Also opens official Google AI pages when the user clicks a card link. |
| `alarms` | permissions | Schedules periodic local background refreshes at the hourly interval chosen by the user in Settings (disabled if the user turns off auto-sync), and schedules a 12-hour native `chrome.runtime.requestUpdateCheck()` call for Chrome Web Store builds so users receive bug fixes promptly. |
| `nativeMessaging` | optional_permissions | Optional permission (not requested at install). Requested only when the user explicitly enables integration with the optional local macOS menu bar companion app, to push a sanitized local quota summary over Chrome Native Messaging on the same machine. |
| `host_permissions` (11 Google domains) | host_permissions | Strictly scoped to the 11 Google AI service domains (`one.google.com`, `aistudio.google.com`, `me.developers.google.com`, `console.cloud.google.com/billing`, `flow.google.com`, `labs.google`, `colab.research.google.com`, `gemini.google.com`, `notebooklm.google.com`, `notebook.google.com`, `antigravity.google.com`) solely to read visible subscription tier and quota numbers from the user's already-authenticated pages. The extension never accesses any other websites. |

---

## Privacy & Data Use Disclosure

**Does the extension collect user data?**
No — all quota snapshots and preferences are read locally and stored exclusively in `chrome.storage.local` on the user's device. Nothing is transmitted to the developer or any third-party server.

### Data Use Certification (Check all 3 boxes in CWS Dashboard)
- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

### Privacy Policy URL [REQUIRED]
`https://kirktools.github.io/google-ai-hub/privacy.html`
> Note: Make sure `site/privacy.html` is pushed and live on GitHub Pages (returning HTTP 200) before clicking Submit for Review!

---

## Distribution & Developer Info

- **Extension ID**: `pcikojpobkohmeahagbdimhofmcddbbg`
- **Store Listing URL**: `https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg`
- **Visibility**: Public
- **Regions**: All regions
- **Homepage URL**: `https://kirktools.github.io/google-ai-hub/`
- **Support URL**: `https://github.com/kirktools/google-ai-hub/issues`

---

## Automated Publishing via GitHub Actions (Chrome Web Store API v2)

推送 `v*.*.*` 标签触发 `.github/workflows/release.yml` 时，除自动创建 GitHub Release 与部署官网外，还会复用**同一份已验证 SHA-256 的 GitHub Release ZIP** 调用 `.github/workflows/publish-cws.yml`（内部执行 `scripts/publish-cws.mjs`），通过 **Chrome Web Store API v2**（`:upload` → 异步时轮询 `:fetchStatus` → `:publish`）自动上传并提交商店发布；同时支持在 GitHub Actions 页面手动运行 **Publish to Chrome Web Store**（支持选择 `publish` / `staged` / `draft` 模式）。

> 若尚未配置下方 Environment Secrets，`release.yml` 会自动跳过商店发布步骤并输出提示，不会阻塞 GitHub Release 与官网部署。

### 1. 创建受保护环境并配置 Environment Secrets

为防止任意分支误触发商店发布，工作流绑定了 `environment: chrome-web-store`。请在 GitHub 仓库 **Settings → Environments → New environment** 创建 `chrome-web-store`：
- 建议开启 **Required reviewers**（审批人）并将 **Deployment branches and tags** 限制为仅允许 `v*.*.*` 标签（或受保护分支）。
- 在该 Environment 下添加以下 **Environment Secrets**：

| Secret 名称 | 是否必填 | 说明 |
|---|---|---|
| `CHROME_PUBLISHER_ID` | 必填 | Chrome Web Store 开发者后台 **Account** 页显示的 Publisher ID（UUID） |
| `CHROME_CLIENT_ID` | 必填 | Google Cloud OAuth 2.0 Client ID（桌面应用类型） |
| `CHROME_CLIENT_SECRET` | 必填 | Google Cloud OAuth 2.0 Client Secret |
| `CHROME_REFRESH_TOKEN` | 必填 | 授权 `https://www.googleapis.com/auth/chromewebstore` 作用域后获取的长期 Refresh Token |
| `CHROME_EXTENSION_ID` | 可选 | 默认为 `pcikojpobkohmeahagbdimhofmcddbbg`，一般无需配置 |

### 2. 获取 OAuth2 Refresh Token（首次一次性配置）

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 启用 **Chrome Web Store API**。
2. 在 **OAuth 同意屏幕** 配置应用（测试模式下将你的开发者 Google 账号加入 Test users；建议发布为 Production 避免测试模式 Refresh Token 7 天过期）。
3. 在 **凭据 → 创建凭据 → OAuth 客户端 ID** 选择「桌面应用（Desktop app）」，记录 `CHROME_CLIENT_ID` 和 `CHROME_CLIENT_SECRET`。
4. 在浏览器打开授权链接（替换 `<CLIENT_ID>`，统一使用 loopback `http://localhost`）：
   ```text
   https://accounts.google.com/o/oauth2/auth?response_type=code&scope=https://www.googleapis.com/auth/chromewebstore&client_id=<CLIENT_ID>&redirect_uri=http://localhost&access_type=offline&prompt=consent
   ```
   完成授权后浏览器会跳转到 `http://localhost/?code=<AUTH_CODE>&scope=...`（页面无法连接属正常现象），从地址栏复制 `code=` 后的参数值。
5. 用拿到的 `<AUTH_CODE>` 换取 `refresh_token`（与第 4 步保持相同的 `redirect_uri=http://localhost`）：
   ```bash
   curl -X POST https://oauth2.googleapis.com/token \
     -d "client_id=<CLIENT_ID>" \
     -d "client_secret=<CLIENT_SECRET>" \
     -d "code=<AUTH_CODE>" \
     -d "grant_type=authorization_code" \
     -d "redirect_uri=http://localhost"
   ```
6. 将返回的 `refresh_token` 与开发者后台的 `CHROME_PUBLISHER_ID` 一起填入 `chrome-web-store` 环境的 Secrets。

### 3. 本地预演与手动发布命令

```bash
# 本地构建并预演（校验 ZIP SHA-256、manifest.json 版本与配置，不调用远程 API）
pnpm package
pnpm publish:cws --dry-run

# 仅上传草稿（需设置 CHROME_PUBLISHER_ID / CHROME_CLIENT_ID / CHROME_CLIENT_SECRET / CHROME_REFRESH_TOKEN）
pnpm publish:cws --mode draft

# 提交审核但审核通过后暂存（STAGED_PUBLISH）
pnpm publish:cws --mode staged
```

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.1.0 | 2026-12-09 | Initial Chrome Web Store submission (`pcikojpobkohmeahagbdimhofmcddbbg`): renamed to Quota Hub for Google AI, shortened EN description to 125 chars, auto-disabled GitHub manual update prompt on CWS builds, added bilingual privacy policy, 1280×800 store assets, desktop auto-binding, and GitHub Actions CWS API v2 auto-publish workflow. | Published |
