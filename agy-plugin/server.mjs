import { execFile } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  getDataDir,
  mergeSnapshotWithLocalAgy,
  readAgyActivity,
  readCachedAgyUsage,
  readLocalAgyConfig,
  resolveTrustedAgyBinary,
  syncAgyUsage,
  writeLocalAgyConfig,
} from './agy-usage.mjs';
import { createUpdateChecker } from './update-check.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://google-ai-hub/app.html';
const UI_HTML_PATH = resolve(__dirname, 'ui/app.html');
const runFile = promisify(execFile);
const BRIDGE_EXECUTABLE = resolve(__dirname, 'bin/google-ai-hub-host');
const GITHUB_PLUGIN_URL = 'https://github.com/kirktools/google-ai-hub/tree/master/agy-plugin';
let bridgeDialogOpen = false;
let pluginUpdateRunning = false;
const DEFAULT_MOCK = process.env.GOOGLE_AI_HUB_MOCK === '1';
const PLUGIN_MANIFEST_PATH = resolve(__dirname, 'plugin.json');
function readPluginVersion() {
  try {
    return JSON.parse(readFileSync(PLUGIN_MANIFEST_PATH, 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const checkPluginUpdate = createUpdateChecker(readPluginVersion);

let backgroundInitTimer = null;
let backgroundPollInterval = null;
let isShuttingDown = false;
let isExitScheduled = false;
const inFlightRequests = new Set();

function trackInFlight(promise) {
  inFlightRequests.add(promise);
  void promise.finally(() => {
    inFlightRequests.delete(promise);
  });
  return promise;
}

function stopBackgroundAgyTimer() {
  if (backgroundInitTimer) {
    clearTimeout(backgroundInitTimer);
    backgroundInitTimer = null;
  }
  if (backgroundPollInterval) {
    clearInterval(backgroundPollInterval);
    backgroundPollInterval = null;
  }
}

function startBackgroundAgyTimer() {
  if (DEFAULT_MOCK || isShuttingDown) return;
  stopBackgroundAgyTimer();
  const config = readLocalAgyConfig();
  if (!config.preferLocalAgyCli) return;
  const tick = () => {
    if (isShuttingDown) {
      stopBackgroundAgyTimer();
      return;
    }
    const latest = readLocalAgyConfig();
    if (!latest.preferLocalAgyCli) {
      stopBackgroundAgyTimer();
      return;
    }
    void trackInFlight(syncAgyUsage({ reason: 'timer', force: false }).catch(() => {}));
  };
  // 启动后延迟 2 秒异步检查一次，不阻塞 MCP 握手
  backgroundInitTimer = setTimeout(() => {
    backgroundInitTimer = null;
    tick();
  }, 2000);
  backgroundInitTimer.unref();
  backgroundPollInterval = setInterval(tick, 60 * 1000);
  backgroundPollInterval.unref();
}

function shutdownServer(exitCode = 0) {
  isShuttingDown = true;
  isExitScheduled = true;
  stopBackgroundAgyTimer();
  process.exit(exitCode);
}

function gracefulShutdown(exitCode = 0) {
  isShuttingDown = true;
  stopBackgroundAgyTimer();
  if (isExitScheduled) return;
  isExitScheduled = true;
  if (inFlightRequests.size === 0) {
    process.exit(exitCode);
    return;
  }
  const fallbackTimer = setTimeout(() => {
    process.exit(exitCode);
  }, 3000);
  fallbackTimer.unref();
  void Promise.allSettled([...inFlightRequests]).finally(() => {
    clearTimeout(fallbackTimer);
    process.exit(exitCode);
  });
}

function getInstalledBridgeHostPath() {
  return join(getDataDir(), 'bin', 'google-ai-hub-host');
}

/** 若用户之前已注册过本地桥接宿主，插件升级启动时自动将包内新版宿主原子同步过去 */
function syncBundledNativeHostIfInstalled() {
  if (process.platform !== 'darwin' || DEFAULT_MOCK) return;
  const targetHost = getInstalledBridgeHostPath();
  let tmpPath = '';
  try {
    accessSync(BRIDGE_EXECUTABLE, constants.X_OK);
    if (!lstatSync(BRIDGE_EXECUTABLE).isFile()) return;
    if (!existsSync(targetHost) || !lstatSync(targetHost).isFile()) return;

    const bundledData = readFileSync(BRIDGE_EXECUTABLE);
    let existingData = null;
    try {
      existingData = readFileSync(targetHost);
    } catch {
      // 目标文件不可读时继续原子覆盖修复，与桌面端保持一致
    }
    if (existingData && existingData.equals(bundledData)) return;

    tmpPath = join(dirname(targetHost), `google-ai-hub-host.tmp.${process.pid}.${Date.now()}`);
    writeFileSync(tmpPath, bundledData, { mode: 0o755 });
    chmodSync(tmpPath, 0o755);
    renameSync(tmpPath, targetHost);
  } catch {
    if (tmpPath) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // 忽略清理失败
      }
    }
  }
}

syncBundledNativeHostIfInstalled();
startBackgroundAgyTimer();

const OFFICIAL_CHROME_EXTENSION_ID = 'pcikojpobkohmeahagbdimhofmcddbbg';

function readChromeBinding() {
  if (process.platform !== 'darwin') return { state: 'unsupported' };

  const applicationSupport = dirname(getDataDir());
  const hostName = 'com.kirktools.google_ai_hub';
  const host = getInstalledBridgeHostPath();
  const registration = join(applicationSupport, 'Google', 'Chrome', 'NativeMessagingHosts', `${hostName}.json`);
  const unbound = { state: existsSync(BRIDGE_EXECUTABLE) ? 'unbound' : 'missing_host' };
  try {
    const info = lstatSync(registration);
    if (!info.isFile() || info.size > 16 * 1024) return unbound;
    const manifest = JSON.parse(readFileSync(registration, 'utf8'));
    if (manifest.name !== hostName || manifest.type !== 'stdio' || manifest.path !== host ||
        !Array.isArray(manifest.allowed_origins) || manifest.allowed_origins.length !== 1) return unbound;
    const match = /^chrome-extension:\/\/([a-p]{32})\/$/.exec(manifest.allowed_origins[0]);
    if (!match) return unbound;
    const isOfficialStore = match[1] === OFFICIAL_CHROME_EXTENSION_ID;

    try {
      accessSync(host, constants.X_OK);
      if (lstatSync(host).isFile()) return { state: 'registered', extensionId: match[1], isOfficialStore };
    } catch {
      // 保留登记的扩展 ID，以便修复缺失的程序。
    }
    return { state: 'repair', extensionId: match[1], isOfficialStore };
  } catch {
    return unbound;
  }
}

async function openChromeBindingDialog() {
  if (process.platform !== 'darwin') return { state: 'unsupported' };
  if (!existsSync(BRIDGE_EXECUTABLE)) return { state: 'missing_host' };
  if (bridgeDialogOpen) return { state: 'busy' };
  bridgeDialogOpen = true;

  try {
    // MCP 调用只能打开本机对话框。扩展 ID 和确认均由用户在原生界面输入。
    const { stdout } = await runFile(BRIDGE_EXECUTABLE, ['--configure-binding'], {
      timeout: 120_000,
      maxBuffer: 4096,
    });
    return JSON.parse(stdout);
  } catch {
    return { state: 'error', message: '桥接窗口未完成。请检查 macOS 是否提示阻止打开，然后重试。' };
  } finally {
    bridgeDialogOpen = false;
  }
}

async function installPluginUpdateViaAgy() {
  if (pluginUpdateRunning) {
    return { ok: false, code: 'busy', currentVersion: readPluginVersion() };
  }
  const agyPath = resolveTrustedAgyBinary();
  if (!agyPath) {
    return { ok: false, code: 'not_installed', currentVersion: readPluginVersion() };
  }
  pluginUpdateRunning = true;
  try {
    // 写死官方插件仓库地址与参数数组，不接受外部传参，无 shell 拼接
    await runFile(agyPath, ['plugin', 'install', GITHUB_PLUGIN_URL], {
      timeout: 60_000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    writeDismissedVersion(undefined);
    return { ok: true, code: 'updated', currentVersion: readPluginVersion() };
  } catch (err) {
    const code = err?.killed || err?.signal === 'SIGTERM' ? 'timeout' : 'exec_failed';
    return { ok: false, code, currentVersion: readPluginVersion() };
  } finally {
    pluginUpdateRunning = false;
  }
}

function getUpdateStatePath() {
  return join(getDataDir(), 'agy-update-state.json');
}

function readDismissedVersion() {
  try {
    const p = getUpdateStatePath();
    if (!existsSync(p)) return undefined;
    const data = JSON.parse(readFileSync(p, 'utf8'));
    return typeof data?.dismissedVersion === 'string' ? data.dismissedVersion : undefined;
  } catch {
    return undefined;
  }
}

function writeDismissedVersion(version) {
  try {
    const dir = getDataDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      getUpdateStatePath(),
      JSON.stringify({ dismissedVersion: version || null }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch {
    // 忽略写入异常
  }
}

function getSnapshotPath() {
  if (process.env.GOOGLE_AI_HUB_SNAPSHOT_PATH) {
    return process.env.GOOGLE_AI_HUB_SNAPSHOT_PATH;
  }
  return join(getDataDir(), 'snapshot.json');
}

function buildMockSnapshot() {
  const now = Date.now();
  return {
    schemaVersion: 1,
    publisherId: 'mock-preview-profile',
    exportedAt: now - 2 * 60 * 1000,
    plan: {
      id: 'pro',
      name: 'Google AI Pro',
      source: 'detected',
      resetDay: 15,
      daysUntilReset: 16,
    },
    progressBarMode: 'remaining',
    cardOrder: ['antigravity', 'gemini', 'google_one', 'ai_studio', 'flow', 'colab', 'notebooklm'],
    platforms: {
      antigravity: {
        id: 'antigravity',
        title: 'Google Antigravity',
        status: 'fallback',
        isCached: true,
        lastSuccessAt: now - 3 * 60 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: 'Gemini 5h 剩 40% · 每周剩 60%',
        groups: [
          {
            title: 'Gemini 模型',
            bars: [
              { key: 'gemini_5h', label: '5 小时窗口', usedPercent: 60, remainingPercent: 40 },
              { key: 'gemini_weekly', label: '每周限额', usedPercent: 40, remainingPercent: 60 },
            ],
            resetText: '5h 重置：2 小时 13 分后 · 每周重置：5 天 9 小时后',
          },
          {
            title: 'Claude / GPT 模型',
            bars: [
              { key: 'claude_0', label: '5 小时窗口', usedPercent: 0, remainingPercent: 100 },
              { key: 'claude_1', label: '每周限额', usedPercent: 0, remainingPercent: 100 },
            ],
          },
        ],
      },
      gemini: {
        id: 'gemini',
        title: 'Google Gemini Apps',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: 'Gemini Pro 权益已激活 · 当前已用 0% / 本周 1%',
        groups: [
          {
            title: 'Google Gemini Apps',
            bars: [
              { key: 'primary', label: '5 小时窗口', usedPercent: 0, remainingPercent: 100 },
              { key: 'secondary', label: '每周限额', usedPercent: 1, remainingPercent: 99 },
            ],
            resetText: '当前窗口重置：23:11 · 每周限额重置：11月30日17:11',
          },
        ],
      },
      google_one: {
        id: 'google_one',
        title: 'Google One 云盘 & AI Credits',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: '云盘已用 0.02 GB / 5 TB',
        groups: [
          {
            title: 'Google One 云盘 & AI Credits',
            bars: [{ key: 'primary', label: '云盘空间', usedPercent: 1, remainingPercent: 99 }],
          },
        ],
      },
      ai_studio: {
        id: 'ai_studio',
        title: 'Google AI Studio / Cloud 赠金',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: '剩余 $310.00 赠金',
        groups: [],
      },
      flow: {
        id: 'flow',
        title: 'Google Flow',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: '可用 1,050 点（含今日 50 点）',
        groups: [
          {
            title: 'Google Flow',
            bars: [
              { key: 'primary', label: '月度 Flow 点数', usedPercent: 0, remainingPercent: 100 },
              { key: 'secondary', label: '今日赠送点数', usedPercent: 0, remainingPercent: 100 },
            ],
          },
        ],
      },
      colab: {
        id: 'colab',
        title: 'Google Colab',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: '可用 200.14 计算单元',
        groups: [],
      },
      notebooklm: {
        id: 'notebooklm',
        title: 'NotebookLM',
        status: 'synced',
        isCached: false,
        lastSuccessAt: now - 2 * 60 * 1000,
        lastAttemptAt: now - 2 * 60 * 1000,
        summaryText: '本日已用 0% · 本周已用 0%',
        groups: [
          {
            title: 'NotebookLM',
            bars: [
              { key: 'primary', label: '本日 AI 用量', usedPercent: 0, remainingPercent: 100 },
              { key: 'secondary', label: '每周限额', usedPercent: 0, remainingPercent: 100 },
            ],
          },
        ],
      },
    },
  };
}

function readSnapshotResult(requestedMode) {
  const mode = requestedMode === 'mock' || requestedMode === 'live'
    ? requestedMode
    : DEFAULT_MOCK
      ? 'mock'
      : 'live';

  if (mode === 'mock') {
    return {
      ok: true,
      mode: 'mock',
      state: 'loaded',
      snapshotPath: getSnapshotPath(),
      snapshot: buildMockSnapshot(),
      localAgy: {
        preferLocalAgyCli: true,
        refreshIntervalMinutes: 30,
        available: true,
        lastFetchedAt: Date.now() - 2 * 60 * 1000,
        lastAttemptAt: Date.now() - 2 * 60 * 1000,
        lastErrorCode: null,
        hasChromeSnapshot: true,
        antigravitySource: 'agy_cli',
      },
      activity: { isRunning: false, activeCount: 0, updatedAt: null },
    };
  }

  const snapshotPath = getSnapshotPath();
  const config = readLocalAgyConfig();
  const agyRecord = readCachedAgyUsage();
  const activity = readAgyActivity();
  const agyAvailable = Boolean(resolveTrustedAgyBinary());

  let chromeSnapshot = null;
  let chromeCorrupted = false;

  if (existsSync(snapshotPath)) {
    try {
      const raw = readFileSync(snapshotPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === 1 && typeof parsed.platforms === 'object') {
        chromeSnapshot = parsed;
      } else {
        chromeCorrupted = true;
      }
    } catch {
      chromeCorrupted = true;
    }
  }

  const merged = mergeSnapshotWithLocalAgy(chromeSnapshot, agyRecord, config);
  const localAgy = {
    preferLocalAgyCli: config.preferLocalAgyCli,
    refreshIntervalMinutes: config.refreshIntervalMinutes,
    available: agyAvailable,
    lastFetchedAt: agyRecord?.fetchedAt ?? null,
    lastAttemptAt: agyRecord?.lastAttemptAt ?? null,
    lastErrorCode: agyRecord?.lastErrorCode ?? null,
    hasChromeSnapshot: Boolean(chromeSnapshot),
    antigravitySource: merged?._meta?.antigravitySource ?? 'none',
  };

  if (merged) {
    return {
      ok: true,
      mode: 'live',
      state: 'loaded',
      snapshotPath,
      snapshot: merged,
      localAgy,
      activity,
    };
  }

  if (chromeCorrupted) {
    return {
      ok: true,
      mode: 'live',
      state: 'corrupted',
      snapshotPath,
      message: '快照文件读取或解析失败，请在 Chrome 扩展中重新同步。',
      localAgy,
      activity,
    };
  }

  return {
    ok: true,
    mode: 'live',
    state: 'missing',
    snapshotPath,
    message: agyAvailable && config.preferLocalAgyCli
      ? '正在通过本机 agy CLI 获取 Antigravity 额度，也可连接 Chrome 扩展同步其余 6 个平台。'
      : '尚未收到本地快照。请在 Chrome 扩展的「设置与备份 → 桌面共享」开启共享。已开启时，点击「发布快照」。',
    localAgy,
    activity,
  };
}

const TOOLS = [
  {
    name: 'chrome_binding_status',
    description: 'Read the shared Chrome bridge registration status.',
    inputSchema: { type: 'object', additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'open_chrome_binding_dialog',
    description: 'Open a local macOS confirmation dialog. The tool cannot register or remove a binding directly.',
    inputSchema: { type: 'object', additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'check_plugin_update',
    description: 'Check the public Google AI Hub AGY release manifest.',
    inputSchema: { type: 'object', properties: { force: { type: 'boolean' } } },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'dismiss_plugin_update',
    description: 'Persist dismissed update version locally for the AGY plugin UI.',
    inputSchema: { type: 'object', properties: { version: { type: 'string' } } },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'install_plugin_update',
    description: 'Install the latest Google AI Hub AGY plugin from the hardcoded official GitHub repository via trusted agy CLI.',
    inputSchema: { type: 'object', additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'open_google_ai_hub',
    description: 'Open the Google AI Hub quota dashboard panel (global page or side pane).',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['live', 'mock'],
          description: 'Optional initial display mode (live local snapshot or mock preview).',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'Google AI Hub' },
          { type: 'aux_pane', title: 'Google AI Hub' },
        ],
      },
    },
  },
  {
    name: 'read_desktop_snapshot',
    description:
      'Read-only local snapshot reader for the Google AI Hub UI iframe (merges cached local agy CLI quota when enabled). Never triggers Chrome collection.',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['live', 'mock'],
        },
      },
    },
    // 注意：visibility: ["app"] 仅为 UI 提示，不作为安全边界（AGY CLI 会忽略此字段）
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'refresh_agy_usage',
    description: 'Trigger a sanitized local `agy usage --json` refresh for the Google AI Hub UI.',
    inputSchema: {
      type: 'object',
      properties: {
        force: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'set_local_agy_config',
    description: 'Update local agy CLI preference (preferLocalAgyCli / refreshIntervalMinutes) for the Google AI Hub UI.',
    inputSchema: {
      type: 'object',
      properties: {
        preferLocalAgyCli: { type: 'boolean' },
        refreshIntervalMinutes: { type: 'number' },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
];

function sendJsonRpc(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (method === 'initialize') {
    return sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: 'google-ai-hub-agy-plugin', version: readPluginVersion() },
      },
    });
  }

  if (method === 'notifications/initialized') {
    return;
  }

  if (method === 'tools/list') {
    return sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: { tools: TOOLS },
    });
  }

  if (method === 'resources/list') {
    return sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: APP_URI,
            name: 'Google AI Hub Dashboard',
            mimeType: 'text/html;profile=mcp-app',
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      },
    });
  }

  if (method === 'resources/read') {
    if (params?.uri !== APP_URI) {
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource: ${params?.uri}` },
      });
    }
    const html = readFileSync(UI_HTML_PATH, 'utf8').replace('__PLUGIN_VERSION__', () => JSON.stringify(readPluginVersion()));
    return sendJsonRpc({
      jsonrpc: '2.0',
      id,
      result: {
        contents: [
          {
            uri: APP_URI,
            mimeType: 'text/html;profile=mcp-app',
            text: html,
          },
        ],
      },
    });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments ?? {};

    if (toolName === 'chrome_binding_status' || toolName === 'open_chrome_binding_dialog') {
      const payload = Object.keys(args).length
        ? { state: 'error', message: '绑定操作请在本机确认窗口完成。' }
        : toolName === 'chrome_binding_status' ? readChromeBinding() : await openChromeBindingDialog();
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
      });
    }

    if (toolName === 'check_plugin_update') {
      const force = args.force === true;
      const result = await checkPluginUpdate(force);
      if (force) writeDismissedVersion(undefined);
      const dismissedVersion = readDismissedVersion();
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ ...result, dismissedVersion }) }],
        },
      });
    }

    if (toolName === 'dismiss_plugin_update') {
      const version = typeof args.version === 'string' ? args.version.trim() : '';
      writeDismissedVersion(version || undefined);
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] },
      });
    }

    if (toolName === 'install_plugin_update') {
      const payload = Object.keys(args).length
        ? { ok: false, code: 'invalid_args', currentVersion: readPluginVersion() }
        : await installPluginUpdateViaAgy();
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
      });
    }

    if (toolName === 'open_google_ai_hub') {
      // 模型入口工具只返回最小状态，绝不把额度明细塞入普通工具结果或聊天上下文
      const minimal = {
        ok: true,
        panel: 'google-ai-hub',
        initialMode: args.mode === 'mock' ? 'mock' : DEFAULT_MOCK ? 'mock' : 'live',
      };
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(minimal) }],
        },
      });
    }

    if (toolName === 'read_desktop_snapshot') {
      const payload = readSnapshotResult(args.mode);
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
    }

    if (toolName === 'refresh_agy_usage') {
      const res = await syncAgyUsage({ reason: 'manual', force: args.force === true });
      const sanitized = {
        ok: Boolean(res?.ok),
        skipped: Boolean(res?.skipped),
        code: typeof res?.code === 'string' ? res.code : 'unknown',
      };
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(sanitized) }],
        },
      });
    }

    if (toolName === 'set_local_agy_config') {
      const next = writeLocalAgyConfig({
        preferLocalAgyCli: typeof args.preferLocalAgyCli === 'boolean' ? args.preferLocalAgyCli : undefined,
        refreshIntervalMinutes:
          typeof args.refreshIntervalMinutes === 'number' ? args.refreshIntervalMinutes : undefined,
      });
      if (next.preferLocalAgyCli && !DEFAULT_MOCK) {
        startBackgroundAgyTimer();
      } else {
        stopBackgroundAgyTimer();
      }
      return sendJsonRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(next) }],
        },
      });
    }

    return sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${toolName}` },
    });
  }

  if (method === 'shutdown') {
    isShuttingDown = true;
    stopBackgroundAgyTimer();
    if (id !== undefined) {
      return sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
    }
    return;
  }

  if (method === 'exit') {
    shutdownServer(0);
    return;
  }

  if (id !== undefined) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const request = JSON.parse(trimmed);
      void trackInFlight(
        handleRequest(request).catch(() => {
          if (request?.id !== undefined) {
            sendJsonRpc({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'Internal error' } });
          }
        })
      );
    } catch {
      // 忽略畸形行
    }
  }
});

// 宿主断开管道时停止后台轮询并等待在途请求完成后干净退出；终止信号立即退出
process.stdin.on('end', () => gracefulShutdown(0));
process.stdin.on('close', () => gracefulShutdown(0));
process.on('SIGTERM', () => shutdownServer(0));
process.on('SIGINT', () => shutdownServer(0));
