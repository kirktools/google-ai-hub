<div align="center">

<img src="public/icons/icon.svg" alt="Google AI Hub Icon" width="76" height="76" />

# Google AI Hub

**Local-First Google AI Subscription & Usage Dashboard (Chrome Manifest V3 Extension)**

100% Local · Zero Password / API Key Input · Zero Third-Party Uploads · Auto Plan Detection · One-Click Silent Sync

[Chrome Web Store](https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg) · [Website](https://kirktools.github.io/google-ai-hub/) · [简体中文 README](README.md) · [Quick Install](#quick-install) · [Security & Privacy](#security--privacy) · [Architecture](#architecture) · [AI Index](site/llms.txt)

<br />

<img src="docs/media/showcase-bilingual.png" alt="Google AI Hub Bilingual Light and Dark Dashboard" width="100%" />

</div>

---

## Walkthrough & Theme Preview

<div align="center">
  <img src="docs/media/demo-walkthrough.gif" alt="Google AI Hub Walkthrough GIF" width="760" />
  <br />
  <sub>One-click silent sync · 7 platforms with pace markers · Light & Dark themes · Auto EN / 中文</sub>
</div>

<br />

| Simplified Chinese · Light Mode | English (Auto) · Dark Mode |
| :---: | :---: |
| <img src="docs/media/dashboard-zh-light.png" alt="Simplified Chinese Light Mode Dashboard" width="380" /> | <img src="docs/media/dashboard-en-dark.png" alt="English Dark Mode Dashboard" width="380" /> |

---

## Why Google AI Hub?

If you subscribe to **Google AI Plus / Google AI Pro / Google AI Ultra (5x / 20x)**, your included quotas are scattered across **Google One, AI Studio / Cloud Credits, Flow, Colab, Gemini, NotebookLM, and Antigravity**:

- Checking remaining quotas means opening 7 different Google domains one by one;
- Monthly **AI Credits, Cloud credits, and Colab Compute Units** are easy to forget and expire unused;
- Handing your Google credentials, cookies, or API keys to a third-party cloud tracker is a non-starter.

**Google AI Hub** is an open-source, local-first Chrome extension that reuses your existing browser session. Click **Sync All** once to gather real remaining quotas across all platforms into one clean dashboard (with automatic English / Simplified Chinese detection) — without ever leaving your machine.

---

## Key Features

- **Automatic Plan & Reset Day Detection**: Detects your current tier (`Free`, `AI Plus`, `AI Pro`, `AI Ultra 5x`, `AI Ultra 20x`) and monthly reset date from `one.google.com`, with manual fallback in Settings.
- **One-Click Sync + Low-Frequency Scheduled Refresh + Passive Updates**:
  - Reuses existing matching tabs or a single temporary background tab, closing temporary tabs right after reading;
  - Built-in `chrome.alarms` hourly refresh (configurable 1–12 hours or off) with a 3-minute cooldown — never calls private APIs;
  - Passively updates local cache whenever you visit those Google pages normally.
- **8-Card Unified Dashboard (Collapsible, Reorderable, Manually Calibratable)**:
  1. **Google One Storage & AI Credits**: Real storage usage bar + monthly AI Credits
  2. **Google AI Studio / Cloud Credits**: Cloud billing credit balance + one-click link to Google Builders Hub
  3. **Google Flow**: Total available credits, monthly + daily bonus progress bars
  4. **Google Colab**: Remaining GPU / TPU Compute Units
  5. **Google Gemini Apps**: 5-hour rolling window + weekly limit bars with exact reset times & usage pace indicator
  6. **NotebookLM**: Daily + weekly AI usage bars and reset schedule
  7. **Google Antigravity**: Gemini & Claude/GPT 5-hour rolling window + weekly quotas with reset countdowns
  8. **Ecosystem Perks (Collapsible)**: Workspace AI, YouTube Premium, Family Sharing
- **Usage Pace & Anti-Waste Alerts**: Linear time-based pace markers show whether you are ahead (reserve) or behind (overdraft) on rolling windows, plus a gentle reminder within 5 days of monthly reset.
- **Bilingual (Auto-Detected) & Themes**: Automatically matches your browser/system language (`English` / `简体中文`) with manual override in Settings; supports System / Light / Dark themes and JSON backup/restore.
- **Graceful Degradation**: Built-in bilingual DOM parsers gracefully fall back to plan reference + direct link + manual calibration if Google updates a page layout.

---

## Quick Install

### Chrome / Edge / Arc / Brave Extension

#### Option 1: Chrome Web Store (Recommended)

1. Open [Quota Hub for Google AI on the Chrome Web Store](https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg).
2. Click **Add to Chrome** — updates are delivered automatically by Chrome, with a fixed official Extension ID (`pcikojpobkohmeahagbdimhofmcddbbg`) that auto-binds with the optional macOS companion app.
3. Click the extension icon in a Chrome profile signed into Google to run your first sync.

#### Option 2: Offline ZIP from GitHub Releases (Fallback / Developers)

1. Download [google-ai-hub-chrome.zip](https://github.com/kirktools/google-ai-hub/releases/latest/download/google-ai-hub-chrome.zip) and extract it to a permanent folder.
2. Open `chrome://extensions/` and enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the folder containing `manifest.json`.
4. Click the extension icon in a Chrome profile signed into Google to run your first sync.

### Let an AI Assistant Install It for You

Paste the prompt below to any local-capable AI assistant:

```text
Please install Google AI Hub following https://kirktools.github.io/google-ai-hub/install.md. Install the Chrome extension by default, preferring the Chrome Web Store listing (https://chromewebstore.google.com/detail/pcikojpobkohmeahagbdimhofmcddbbg); only use the offline ZIP (https://github.com/kirktools/google-ai-hub/releases/latest/download/google-ai-hub-chrome.zip) if the store is unavailable or I ask for it. Only set up the macOS app or AGY plugin if I explicitly ask. Let me handle any browser or OS confirmation dialogs.
```

### Optional Desktop Companions

Both companions read local **Antigravity** usage directly via `agy usage --json` (with Chrome snapshot fallback) and can merge all 7 platforms via opt-in local desktop sharing (**Desktop Sharing / Native Messaging currently supports Google Chrome only**, while the standalone extension works on Chrome / Edge / Arc / Brave). With the Chrome Web Store extension (`pcikojpobkohmeahagbdimhofmcddbbg`), the macOS Menu Bar App binds automatically on launch (and AGY offers one-click binding); unpacked developer builds remain supported via custom ID binding:

| macOS Menu Bar App | Antigravity (AGY) Plugin |
| :---: | :---: |
| <img src="docs/media/desktop-macos-showcase.png" alt="macOS Menu Bar App Preview" width="460" /> | <img src="docs/media/desktop-agy-showcase.png" alt="Antigravity AGY Plugin Preview" width="460" /> |
| Live menu bar summary, AGY active breathing dot & popover | Full-page (`global`) & chat side-pane (`aux_pane`) views |
| [Download DMG](https://kirktools.github.io/google-ai-hub/#desktop-macos) · [macOS Guide](desktop/macos/README.md) | `agy plugin install https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin` · [AGY Guide](agy-plugin/README.md) |

### Build from Source

Requires Node.js `>= 20` and pnpm `>= 9`:

```bash
git clone https://github.com/kirktools/google-ai-hub.git
cd google-ai-hub
pnpm install
pnpm check
```

Then load `google-ai-hub/dist` via `chrome://extensions/`.

---

## Security & Privacy

Every line of code is open for audit in `public/manifest.json` and `src/`:

- **Zero Third-Party Uploads**: No analytics, telemetry, or external servers (update checks only fetch read-only version metadata from GitHub Pages / GitHub Releases).
- **Zero Credential Access**: Never asks for passwords or API keys, and **never requests the `cookies` permission**. It only parses visible rendered text on whitelisted official Google pages inside your own browser.
- **Local-Only Storage**: Cached quotas and preferences live in `chrome.storage.local`. Exported JSON backups strip account labels automatically.
- **Opt-In Desktop Sharing**: Disabled by default. Only requests `nativeMessaging` when explicitly enabled, and writes a minimal sanitized snapshot (no emails, account labels, notes, or credentials).
- **Strict Minimal Permissions**:

| Permission / Script | Purpose | Explicitly Does NOT Do |
| :--- | :--- | :--- |
| `storage` | Store local quota cache and UI preferences in `chrome.storage.local` | No cloud sync or external upload |
| `tabs` | Reuse one background tab during sync and close it right after; open official pages on click | Never reads unrelated tabs or browsing history |
| `alarms` | Optional hourly scheduled refresh (1–12h or off) | No high-frequency polling |
| `host_permissions` (11 official Google hosts only) | Visible text parsing on `one.google.com`, `aistudio.google.com`, `me.developers.google.com`, `console.cloud.google.com/billing*`, `flow.google.com`, `labs.google`, `colab.research.google.com`, `gemini.google.com`, `notebooklm.google.com`, `notebook.google.com`, `antigravity.google.com` | **No `<all_urls>`**, never touches Gmail, Drive, banking, or any other site |
| `antigravity-background.js` (`world: "MAIN"`, restricted to `antigravity.google.com/remote*`) | Only activates on temporary background sync tabs opened by this extension (`pathname === '/remote'`, `hash === '#google-ai-hub-background-sync'`, and `document.hidden === true`), overriding `document.hidden` / `visibilityState` so the Antigravity usage panel finishes rendering in the background | Never affects normal user-opened Antigravity tabs, never intercepts network traffic, and reads/sends zero extra data (11 lines total — audit [public/antigravity-background.js](public/antigravity-background.js)) |

---

## Architecture

```text
google-ai-hub/
├── public/
│   ├── manifest.json             # Manifest V3 minimal-permission config
│   ├── _locales/                 # Chrome extension i18n (en / zh_CN)
│   └── antigravity-background.js # 11-line background visibility helper
├── src/
│   ├── shared/                   # Types, plans, i18n, storage, pace & update check
│   ├── background/               # Service worker: single-tab sync, alarms, cooldown
│   ├── content/parsers/          # Per-site DOM parsers (Shadow DOM + bilingual tolerant)
│   └── popup/                    # 400px React + Tailwind dashboard
├── desktop/macos/                # Native macOS menu bar app (Swift / AppKit)
├── agy-plugin/                   # Antigravity MCP UI plugin & lifecycle hooks
└── site/                         # Bilingual static landing page (GitHub Pages)
```

---

## Disclaimer & License

- Independent open-source community tool, not affiliated with Google LLC. All product names and trademarks belong to their respective owners.
- Released under the [MIT License](LICENSE). Issues and PRs are welcome!
