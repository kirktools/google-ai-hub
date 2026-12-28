import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';
import { createInitialState, loadState, saveState } from '../src/shared/storage';
import type {
  ParsedSiteResult,
  RuntimeMessage,
  RuntimeResponse,
  SyncableBenefitId,
} from '../src/shared/types';

type MessageListener = (
  message: RuntimeMessage,
  sender: { tab?: { id?: number } },
  sendResponse: (res: RuntimeResponse) => void
) => boolean | undefined;

type AlarmListener = (alarm: { name: string }) => void;

type TabUpdatedListener = (tabId: number, info: { status?: string }) => void;

type UpdateAvailableListener = (details: { version: string }) => void;

interface MockChromeHarness {
  reset: () => void;
  sendMessage: (
    message: RuntimeMessage,
    sender?: { tab?: { id?: number } }
  ) => Promise<RuntimeResponse | undefined>;
  triggerAlarm: (name: string) => void;
  triggerInstalled: () => void;
  triggerStartup: () => void;
  triggerUpdateAvailable: (version: string) => void;
  setStoreBuild: (isStore: boolean) => void;
  setUpdateCheckHandler: (
    fn: (() => Promise<{ status: 'update_available' | 'no_update' | 'throttled'; version: string }>) | null
  ) => void;
  getUpdateCheckCalls: () => number;
  getReloadCalls: () => number;
  getAlarms: () => Map<string, { periodInMinutes?: number }>;
  getCreatedAlarms: () => Array<{ name: string; periodInMinutes?: number }>;
  setExtractHook: (
    hook:
      | ((tabId: number, benefitId: SyncableBenefitId) => Promise<ParsedSiteResult>)
      | null
  ) => void;
  setExistingTabIds: (tabs: Array<{ id: number; url: string }>) => void;
  setNativeHostMock: (
    options: {
      permitted: boolean;
      handler?: (message: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>;
    }
  ) => void;
  setNavigationOverride: (fn: ((url: string) => { url: string; status?: string }) | null) => void;
  getNavigatedUrls: () => string[];
  getCreatedTabIds: () => number[];
  getRemovedTabIds: () => number[];
}

function createMockChromeHarness(): MockChromeHarness {
  const store: Record<string, unknown> = {};
  const messageListeners: MessageListener[] = [];
  const alarmListeners: AlarmListener[] = [];
  const installedListeners: Array<() => void> = [];
  const startupListeners: Array<() => void> = [];
  const updateAvailableListeners: UpdateAvailableListener[] = [];
  const tabUpdatedListeners = new Set<TabUpdatedListener>();
  const alarmsMap = new Map<string, { name: string; periodInMinutes?: number }>();
  let createdAlarms: Array<{ name: string; periodInMinutes?: number }> = [];

  let isStoreBuild = false;
  let updateCheckCalls = 0;
  let reloadCalls = 0;
  let updateCheckHandler:
    | (() => Promise<{ status: 'update_available' | 'no_update' | 'throttled'; version: string }>)
    | null = null;

  let nextTabId = 100;
  let tabsById = new Map<number, { id: number; url: string; status: string }>();
  let existingTabs: Array<{ id: number; url: string }> = [];
  let createdTabIds: number[] = [];
  let removedTabIds: number[] = [];
  let navigatedUrls: string[] = [];
  let navigationOverride: ((url: string) => { url: string; status?: string }) | null = null;
  let extractHook:
    | ((tabId: number, benefitId: SyncableBenefitId) => Promise<ParsedSiteResult>)
    | null = null;
  let nativePermitted = false;
  let nativeHostHandler:
    | ((message: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>)
    | null = null;

  const defaultResult = (benefitId: SyncableBenefitId): ParsedSiteResult => ({
    benefitId,
    status: 'synced',
    metrics: {
      primaryText: `${benefitId} synced`,
      percent: 25,
    },
  });

  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        async get(key: string) {
          const val = store[key];
          return { [key]: val === undefined ? undefined : structuredClone(val) };
        },
        async set(items: Record<string, unknown>) {
          for (const [k, v] of Object.entries(items)) {
            store[k] = structuredClone(v);
          }
        },
      },
      onChanged: {
        addListener: () => {},
        removeListener: () => {},
      },
    },
    tabs: {
      async query() {
        return existingTabs.map((t) => ({ ...t, status: 'complete' }));
      },
      async create({ url }: { url: string }) {
        navigatedUrls.push(url);
        const resolved = navigationOverride ? navigationOverride(url) : { url, status: 'complete' };
        const id = ++nextTabId;
        const tab = { id, url: resolved.url, status: resolved.status ?? 'complete' };
        tabsById.set(id, tab);
        createdTabIds.push(id);
        return { ...tab };
      },
      async update(tabId: number, { url }: { url?: string }) {
        if (url) navigatedUrls.push(url);
        const current = tabsById.get(tabId) ?? { id: tabId, url: url ?? '', status: 'complete' };
        const nextUrl = url ?? current.url;
        const resolved = url && navigationOverride ? navigationOverride(url) : { url: nextUrl, status: 'complete' };
        const updated = { ...current, url: resolved.url, status: resolved.status ?? 'complete' };
        tabsById.set(tabId, updated);
        if (updated.status === 'complete') {
          for (const fn of tabUpdatedListeners) {
            fn(tabId, { status: 'complete' });
          }
        }
        return { ...updated };
      },
      async get(tabId: number) {
        const tab = tabsById.get(tabId);
        if (!tab) throw new Error(`Tab ${tabId} not found`);
        return { ...tab };
      },
      async reload(tabId: number) {
        for (const fn of tabUpdatedListeners) {
          fn(tabId, { status: 'complete' });
        }
      },
      async remove(tabId: number) {
        removedTabIds.push(tabId);
        tabsById.delete(tabId);
      },
      async sendMessage(tabId: number, message: RuntimeMessage): Promise<RuntimeResponse> {
        if (message.type === 'EXTRACT_PAGE_DATA') {
          const data = extractHook
            ? await extractHook(tabId, message.benefitId)
            : defaultResult(message.benefitId);
          return { ok: true, data };
        }
        return { ok: true };
      },
      onUpdated: {
        addListener: (fn: TabUpdatedListener) => tabUpdatedListeners.add(fn),
        removeListener: (fn: TabUpdatedListener) => tabUpdatedListeners.delete(fn),
      },
    },
    alarms: {
      async get(name: string) {
        return alarmsMap.get(name);
      },
      async clear(name?: string) {
        if (name) {
          return alarmsMap.delete(name);
        }
        alarmsMap.clear();
        return true;
      },
      create(name: string, info: { periodInMinutes?: number }) {
        alarmsMap.set(name, { name, periodInMinutes: info?.periodInMinutes });
        createdAlarms.push({ name, periodInMinutes: info?.periodInMinutes });
      },
      onAlarm: {
        addListener: (fn: AlarmListener) => alarmListeners.push(fn),
      },
    },
    permissions: {
      async contains() {
        return nativePermitted;
      },
    },
    runtime: {
      get id() {
        return isStoreBuild ? 'pcikojpobkohmeahagbdimhofmcddbbg' : 'dev-local-extension-id';
      },
      getManifest() {
        return isStoreBuild
          ? { version: '1.2.3', update_url: 'https://clients2.google.com/service/update2/crx' }
          : { version: '1.2.3' };
      },
      async requestUpdateCheck() {
        updateCheckCalls += 1;
        if (updateCheckHandler) {
          return updateCheckHandler();
        }
        return { status: 'no_update', version: '' };
      },
      reload() {
        reloadCalls += 1;
      },
      async sendNativeMessage(_hostName: string, message: Record<string, unknown>) {
        if (!nativeHostHandler) {
          throw new Error('Specified native messaging host not found.');
        }
        return nativeHostHandler(message);
      },
      onMessage: {
        addListener: (fn: MessageListener) => messageListeners.push(fn),
      },
      onStartup: {
        addListener: (fn: () => void) => startupListeners.push(fn),
      },
      onInstalled: {
        addListener: (fn: () => void) => installedListeners.push(fn),
      },
      onUpdateAvailable: {
        addListener: (fn: UpdateAvailableListener) => updateAvailableListeners.push(fn),
      },
    },
  };

  return {
    reset() {
      for (const key of Object.keys(store)) delete store[key];
      alarmsMap.clear();
      createdAlarms = [];
      isStoreBuild = false;
      updateCheckCalls = 0;
      reloadCalls = 0;
      updateCheckHandler = null;
      tabsById = new Map();
      existingTabs = [];
      createdTabIds = [];
      removedTabIds = [];
      navigatedUrls = [];
      navigationOverride = null;
      extractHook = null;
      nativePermitted = false;
      nativeHostHandler = null;
    },
    sendMessage(message, sender = {}) {
      return new Promise((resolve) => {
        let responded = false;
        const sendResponse = (res: RuntimeResponse) => {
          if (!responded) {
            responded = true;
            resolve(res);
          }
        };
        for (const fn of messageListeners) {
          const asyncFlag = fn(message, sender, sendResponse);
          if (!asyncFlag && !responded) {
            resolve(undefined);
          }
        }
      });
    },
    triggerAlarm(name: string) {
      for (const fn of alarmListeners) {
        fn({ name });
      }
    },
    triggerInstalled() {
      for (const fn of installedListeners) fn();
    },
    triggerStartup() {
      for (const fn of startupListeners) fn();
    },
    triggerUpdateAvailable(version: string) {
      for (const fn of updateAvailableListeners) fn({ version });
    },
    setStoreBuild(isStore: boolean) {
      isStoreBuild = isStore;
    },
    setUpdateCheckHandler(fn) {
      updateCheckHandler = fn;
    },
    getUpdateCheckCalls: () => updateCheckCalls,
    getReloadCalls: () => reloadCalls,
    getAlarms: () => new Map(alarmsMap),
    getCreatedAlarms: () => [...createdAlarms],
    setExtractHook(hook) {
      extractHook = hook;
    },
    setExistingTabIds(tabs) {
      existingTabs = tabs;
    },
    setNativeHostMock({ permitted, handler }) {
      nativePermitted = permitted;
      nativeHostHandler = handler ?? null;
    },
    setNavigationOverride(fn) {
      navigationOverride = fn;
    },
    getNavigatedUrls: () => [...navigatedUrls],
    getCreatedTabIds: () => [...createdTabIds],
    getRemovedTabIds: () => [...removedTabIds],
  };
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for condition');
}

describe('background 同步标签页被动上报隔离与死锁自愈', () => {
  const harness = createMockChromeHarness();

  before(async () => {
    await import('../src/background/index');
  });

  beforeEach(async () => {
    harness.reset();
    await saveState(createInitialState());
  });

  it('忽略来自后台临时同步标签页的 PASSIVE_PARSE_RESULT（含 notebooklm 与关闭后晚到消息），保留普通用户页被动上报', async () => {
    let releaseExtract!: () => void;
    let syncTabIdObserved: number | undefined;
    const extractStarted = new Promise<void>((resolve) => {
      harness.setExtractHook(async (tabId, benefitId) => {
        syncTabIdObserved = tabId;
        resolve();
        await new Promise<void>((r) => {
          releaseExtract = r;
        });
        return {
          benefitId,
          status: 'synced',
          metrics: { primaryText: '主同步结果 NotebookLM', percent: 18 },
        };
      });
    });

    const startRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'notebooklm' });
    assert.equal(startRes?.ok, true);

    await extractStarted;
    assert.ok(syncTabIdObserved !== undefined, '应创建后台同步临时标签页');

    // 1. 后台临时同步标签页在同步过程中发送 notebooklm 的 PASSIVE_PARSE_RESULT -> 必须忽略
    const passiveFromSyncTab = await harness.sendMessage(
      {
        type: 'PASSIVE_PARSE_RESULT',
        payload: {
          benefitId: 'notebooklm',
          status: 'synced',
          metrics: { primaryText: '临时标签页被动噪音', percent: 99 },
        },
      },
      { tab: { id: syncTabIdObserved } }
    );
    assert.equal(passiveFromSyncTab?.ok, true);

    // 2. 同一后台临时标签页上报其他 benefitId -> 也必须忽略
    await harness.sendMessage(
      {
        type: 'PASSIVE_PARSE_RESULT',
        payload: {
          benefitId: 'gemini',
          status: 'synced',
          metrics: { primaryText: '临时标签页跨站噪音', percent: 88 },
        },
      },
      { tab: { id: syncTabIdObserved } }
    );

    // 3. 非临时标签页在主动同步同一平台期间发来被动上报 -> 也必须忽略
    await harness.sendMessage(
      {
        type: 'PASSIVE_PARSE_RESULT',
        payload: {
          benefitId: 'notebooklm',
          status: 'synced',
          metrics: { primaryText: '同平台并发被动噪音', percent: 77 },
        },
      },
      { tab: { id: 999 } }
    );

    // 4. 在正在同步期间，再次触发手动同步仍应被正常拒绝
    const duplicateRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'gemini' });
    assert.equal(duplicateRes?.ok, false);

    // 放行主同步完成
    releaseExtract();
    await waitUntil(async () => !(await loadState()).syncProgress.running);

    const afterSync = await loadState();
    assert.equal(afterSync.syncProgress.running, false);
    assert.equal(afterSync.benefits.notebooklm.metrics.primaryText, '主同步结果 NotebookLM');
    assert.equal(afterSync.benefits.notebooklm.metrics.percent, 18);
    assert.equal(afterSync.benefits.gemini.status, 'idle');
    assert.ok(harness.getRemovedTabIds().includes(syncTabIdObserved));

    // 5. 刚关闭的后台同步标签页若有晚到 IPC 消息，仍应忽略
    await harness.sendMessage(
      {
        type: 'PASSIVE_PARSE_RESULT',
        payload: {
          benefitId: 'notebooklm',
          status: 'synced',
          metrics: { primaryText: '关闭前残余被动噪音', percent: 66 },
        },
      },
      { tab: { id: syncTabIdObserved } }
    );
    assert.equal((await loadState()).benefits.notebooklm.metrics.percent, 18);

    // 6. 同步结束后，普通用户标签页的被动上报应正常生效
    await harness.sendMessage(
      {
        type: 'PASSIVE_PARSE_RESULT',
        payload: {
          benefitId: 'notebooklm',
          status: 'synced',
          metrics: { primaryText: '用户主动打开标签页更新', percent: 31 },
        },
      },
      { tab: { id: 8888 } }
    );
    assert.equal((await loadState()).benefits.notebooklm.metrics.percent, 31);
  });

  it('持久化状态残留 syncProgress.running = true（内存未在同步）时，手动 SYNC_SINGLE 可自动恢复执行', async () => {
    const stale = createInitialState();
    const oldSyncedAt = Date.now() - 21 * 3600_000;
    stale.syncProgress = {
      running: true,
      mode: 'all',
      currentStep: 7,
      totalSteps: 7,
      currentTargetId: 'notebooklm',
      currentLabel: '正在同步 7/7：NotebookLM',
      startedAt: null,
      updatedAt: null,
      lastSyncedAt: oldSyncedAt,
      lastCooldownUntil: null,
    };
    await saveState(stale);

    // 提供一个已打开标签页让单次同步快速完成
    harness.setExistingTabIds([{ id: 501, url: 'https://notebook.google.com/' }]);

    const res = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'notebooklm' });
    assert.equal(res?.ok, true);

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && (s.syncProgress.lastSyncedAt ?? 0) > oldSyncedAt;
    });

    const healed = await loadState();
    assert.equal(healed.syncProgress.running, false);
    assert.equal(healed.syncProgress.currentLabel, '同步完成');
    assert.equal(healed.benefits.notebooklm.status, 'synced');
  });

  it('持久化状态残留 syncProgress.running = true 时，手动 SYNC_ALL 与定时 alarms.onAlarm 均可自动自愈并执行同步', async () => {
    // 准备已打开的现有标签页加快 7 步队列执行（antigravity 固定走临时标签页）
    harness.setExistingTabIds([
      { id: 601, url: 'https://gemini.google.com/usage' },
      { id: 602, url: 'https://one.google.com/storage' },
      { id: 603, url: 'https://console.cloud.google.com/billing' },
      { id: 604, url: 'https://one.google.com/ai/activity' },
      { id: 605, url: 'https://colab.research.google.com/notebooks/empty.ipynb' },
      { id: 606, url: 'https://notebook.google.com/' },
    ]);

    // 场景 A：模拟 Service Worker 重启后残留的 running=true，触发手动 SYNC_ALL
    const stuckForManual = createInitialState();
    const oldTs = Date.now() - 21 * 3600_000;
    stuckForManual.syncProgress = {
      running: true,
      mode: 'all',
      currentStep: 7,
      totalSteps: 7,
      currentTargetId: 'notebooklm',
      currentLabel: '正在同步 7/7：NotebookLM',
      startedAt: Date.now() - 10_000,
      updatedAt: Date.now() - 5_000,
      lastSyncedAt: oldTs,
      lastCooldownUntil: null,
    };
    await saveState(stuckForManual);

    const manualRes = await harness.sendMessage({ type: 'SYNC_ALL' });
    assert.equal(manualRes?.ok, true);

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && (s.syncProgress.lastSyncedAt ?? 0) > oldTs;
    }, 10_000);

    const afterManual = await loadState();
    assert.equal(afterManual.syncProgress.running, false);
    assert.equal(afterManual.benefits.antigravity.status, 'synced');
    assert.equal(afterManual.benefits.notebooklm.status, 'synced');

    // 场景 B：再次写入脏状态 running=true，触发定时 chrome.alarms.onAlarm 自动恢复
    const stuckForAlarm = await loadState();
    const beforeAlarmSyncedAt = stuckForAlarm.syncProgress.lastSyncedAt ?? 0;
    stuckForAlarm.settings.autoSyncIntervalMinutes = 60;
    stuckForAlarm.syncProgress = {
      ...stuckForAlarm.syncProgress,
      running: true,
      mode: 'all',
      currentStep: 7,
      totalSteps: 7,
      currentTargetId: 'notebooklm',
      currentLabel: '正在同步 7/7：NotebookLM',
      startedAt: Date.now() - 21 * 3600_000,
      updatedAt: Date.now() - 21 * 3600_000,
    };
    await saveState(stuckForAlarm);

    harness.triggerAlarm('google_ai_hub_auto_sync');

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && (s.syncProgress.lastSyncedAt ?? 0) > beforeAlarmSyncedAt;
    }, 10_000);

    const afterAlarm = await loadState();
    assert.equal(afterAlarm.syncProgress.running, false);
    assert.equal(afterAlarm.syncProgress.currentLabel, '同步完成');

    // 场景 C：Popup 打开时发送 RECONCILE_SYNC_STATE 立即清理残留脏状态
    const stuckForPopup = await loadState();
    stuckForPopup.syncProgress.running = true;
    stuckForPopup.syncProgress.currentLabel = '正在同步 7/7：NotebookLM';
    await saveState(stuckForPopup);

    const reconcileRes = await harness.sendMessage({ type: 'RECONCILE_SYNC_STATE' });
    assert.equal(reconcileRes?.ok, true);
    assert.equal((await loadState()).syncProgress.running, false);
  });

  it('DESKTOP_BRIDGE_PULL_AGY 可反向拉取本机 agy-usage.json 且单卡刷新可免开后台页复用', async () => {
    const initial = createInitialState();
    initial.settings.desktopShareEnabled = true;
    initial.desktopBridge.status = 'connected';
    await saveState(initial);

    const freshTs = Date.now() - 30_000;
    const makeLocalUsage = (fetchedAt: number, gemini5hUsed: number) => ({
      schemaVersion: 1,
      source: 'agy_cli',
      fetchedAt,
      lastAttemptAt: fetchedAt,
      lastErrorCode: null,
      platform: {
        id: 'antigravity',
        title: 'Google Antigravity',
        status: 'synced',
        isCached: false,
        lastSuccessAt: fetchedAt,
        lastAttemptAt: fetchedAt,
        summaryText: `Gemini 5h 剩 ${100 - gemini5hUsed}%`,
        groups: [
          {
            title: 'Gemini 模型',
            bars: [
              {
                key: 'gemini_5h',
                label: '5 小时窗口',
                usedPercent: gemini5hUsed,
                remainingPercent: 100 - gemini5hUsed,
              },
            ],
            resetText: '5h 重置：4 小时后',
          },
        ],
      },
    });

    harness.setNativeHostMock({
      permitted: true,
      handler: (msg) => {
        if (msg.action === 'read_agy_usage') {
          return { ok: true, available: true, usage: makeLocalUsage(freshTs, 35) };
        }
        return { ok: true };
      },
    });

    // 1. 打开 Popup 时主动反向拉取
    const pullRes = await harness.sendMessage({ type: 'DESKTOP_BRIDGE_PULL_AGY' });
    assert.equal(pullRes?.ok, true);
    assert.equal(pullRes?.updated, true);

    const afterPull = await loadState();
    assert.equal(afterPull.benefits.antigravity.status, 'synced');
    assert.equal(afterPull.benefits.antigravity.metrics.percent, 35);
    assert.equal(afterPull.benefits.antigravity.updatedAt, freshTs);
    assert.equal(harness.getCreatedTabIds().length, 0);

    // 2. 本机 agy-usage.json 又有更新值 -> 单卡刷新直接复用，不开后台标签页
    const newerTs = freshTs + 15_000;
    harness.setNativeHostMock({
      permitted: true,
      handler: (msg) => {
        if (msg.action === 'read_agy_usage') {
          return { ok: true, available: true, usage: makeLocalUsage(newerTs, 42) };
        }
        return { ok: true };
      },
    });

    const singleRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'antigravity' });
    assert.equal(singleRes?.ok, true);

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && s.syncProgress.lastSyncedAt !== null;
    });
    const afterSingle = await loadState();
    assert.equal(afterSingle.benefits.antigravity.metrics.percent, 42);
    assert.equal(afterSingle.benefits.antigravity.updatedAt, newerTs);
    assert.equal(harness.getCreatedTabIds().length, 0);

    // 3. 旧版 Native Host 返回 UNKNOWN_ACTION 时静默忽略，不污染 desktopBridge.status
    harness.setNativeHostMock({
      permitted: true,
      handler: () => ({ ok: false, code: 'UNKNOWN_ACTION', error: '不支持的宿主指令' }),
    });
    const legacyRes = await harness.sendMessage({ type: 'DESKTOP_BRIDGE_PULL_AGY' });
    assert.equal(legacyRes?.ok, false);
    assert.equal(legacyRes?.updated, false);
    assert.equal((await loadState()).desktopBridge.status, 'connected');

    // 4. 本机 agy-usage.json 已过期（超过 10 分钟）时，即使时间戳比浏览器新，单卡刷新也不得跳过网页抓取
    const staleState = createInitialState();
    staleState.settings.desktopShareEnabled = true;
    staleState.desktopBridge.status = 'connected';
    await saveState(staleState);

    const expiredTs = Date.now() - 30 * 60_000;
    harness.setNativeHostMock({
      permitted: true,
      handler: (msg) => {
        if (msg.action === 'read_agy_usage') {
          return { ok: true, available: true, usage: makeLocalUsage(expiredTs, 77) };
        }
        return { ok: true };
      },
    });
    let extractedAntigravityCount = 0;
    harness.setExtractHook(async (_tabId, benefitId) => {
      if (benefitId === 'antigravity') extractedAntigravityCount += 1;
      return {
        benefitId,
        status: 'synced',
        metrics: { primaryText: `${benefitId} web fresh`, percent: 15 },
      };
    });

    const singleStaleRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'antigravity' });
    assert.equal(singleStaleRes?.ok, true);
    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && s.syncProgress.lastSyncedAt !== null;
    });
    assert.equal(extractedAntigravityCount, 1);
    assert.equal((await loadState()).benefits.antigravity.metrics.percent, 15);

    // 5. SYNC_ALL 时若本机 agy-usage.json 在 10 分钟内新鲜，跳过 Antigravity 网页抓取
    extractedAntigravityCount = 0;
    const beforeAll = await loadState();
    const prevAllSyncedAt = beforeAll.syncProgress.lastSyncedAt ?? 0;
    const veryFreshTs = Date.now() - 10_000;
    harness.setNativeHostMock({
      permitted: true,
      handler: (msg) => {
        if (msg.action === 'read_agy_usage') {
          return { ok: true, available: true, usage: makeLocalUsage(veryFreshTs, 28) };
        }
        return { ok: true };
      },
    });
    const allRes = await harness.sendMessage({ type: 'SYNC_ALL', force: true });
    assert.equal(allRes?.ok, true);
    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && (s.syncProgress.lastSyncedAt ?? 0) > prevAllSyncedAt;
    }, 10_000);
    assert.equal(extractedAntigravityCount, 0);
  });

  it('断网时定时自动同步跳过创建标签页并记录指数退避，成功同步后清空退避状态', async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });

    try {
      const beforeTs = Date.now();
      harness.triggerAlarm('google_ai_hub_auto_sync');

      await waitUntil(async () => {
        const s = await loadState();
        return (s.syncProgress.autoSyncConsecutiveFailures ?? 0) === 1;
      });

      const afterOffline = await loadState();
      assert.equal(harness.getCreatedTabIds().length, 0);
      assert.equal(afterOffline.syncProgress.running, false);
      assert.equal(afterOffline.syncProgress.autoSyncConsecutiveFailures, 1);
      assert.ok(
        typeof afterOffline.syncProgress.autoSyncNextRetryAt === 'number' &&
          afterOffline.syncProgress.autoSyncNextRetryAt >= beforeTs + 2 * 60 * 60_000 - 1000
      );

      // 仍在退避期内，即使恢复在线，定时闹钟也不应立即创建标签页发起请求
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { onLine: true },
      });
      harness.triggerAlarm('google_ai_hub_auto_sync');
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(harness.getCreatedTabIds().length, 0);

      // 用户手动同步成功后，退避计数与下次重试时间应立即清空
      const manualRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'gemini' });
      assert.equal(manualRes?.ok, true);
      await waitUntil(async () => {
        const s = await loadState();
        return !s.syncProgress.running && s.syncProgress.lastSyncedAt !== null;
      });

      const afterRecovery = await loadState();
      assert.equal(afterRecovery.syncProgress.autoSyncConsecutiveFailures, 0);
      assert.equal(afterRecovery.syncProgress.autoSyncNextRetryAt, null);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, 'navigator', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  it('在线但代理/梯子不可达（落到 chrome-error://）时，打开首站即熔断剩余站点并进入指数退避', async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true },
    });
    harness.setNavigationOverride(() => ({
      url: 'chrome-error://chromewebdata/',
      status: 'complete',
    }));

    try {
      const beforeTs = Date.now();
      harness.triggerAlarm('google_ai_hub_auto_sync');

      await waitUntil(async () => {
        const s = await loadState();
        return !s.syncProgress.running && (s.syncProgress.autoSyncConsecutiveFailures ?? 0) === 1;
      });

      // 首站遇到 chrome-error:// 立即熔断，不再继续打开其余 6 个 Google 页面
      assert.equal(harness.getNavigatedUrls().length, 1);
      assert.equal(harness.getCreatedTabIds().length, 1);
      assert.equal(harness.getRemovedTabIds().length, 1);

      const afterFail = await loadState();
      assert.equal(afterFail.syncProgress.autoSyncConsecutiveFailures, 1);
      assert.ok(
        typeof afterFail.syncProgress.autoSyncNextRetryAt === 'number' &&
          afterFail.syncProgress.autoSyncNextRetryAt >= beforeTs + 2 * 60 * 60_000 - 1000
      );
      assert.ok(afterFail.syncProgress.lastError);

      // 退避期内弹窗触发的 automatic SYNC_ALL 也应被拦截，不新开标签页
      const autoRes = await harness.sendMessage({ type: 'SYNC_ALL', automatic: true });
      assert.equal(autoRes?.ok, false);
      assert.equal(harness.getNavigatedUrls().length, 1);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, 'navigator', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  it('连续 2 个站点均无响应（如代理静默丢包）时熔断剩余站点并进入退避，而非打满全部 7 站', async () => {
    harness.setExtractHook(async (_tabId, benefitId) => ({
      benefitId,
      status: 'fallback',
      metrics: {},
      debugInfo: { host: 'one.google.com', reason: 'content_script_unresponsive' },
      message: '未能从后台标签页读取到内容',
    }));

    harness.triggerAlarm('google_ai_hub_auto_sync');

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && (s.syncProgress.autoSyncConsecutiveFailures ?? 0) === 1;
    }, 8_000);

    // 仅尝试前 2 个站点即触发熔断，不会继续打开后 5 个站点
    assert.equal(harness.getNavigatedUrls().length, 2);
    assert.equal(harness.getRemovedTabIds().length, 1);
  });

  it('多数站点为 unauthenticated 且仅 1 站偶发 unresponsive 时，不误判全量网络失败或触发退避', async () => {
    harness.setExtractHook(async (_tabId, benefitId) => {
      if (benefitId === 'gemini') {
        return {
          benefitId,
          status: 'fallback',
          metrics: {},
          debugInfo: { host: 'gemini.google.com', reason: 'content_script_unresponsive' },
          message: '未能从后台标签页读取到内容',
        };
      }
      return {
        benefitId,
        status: 'unauthenticated',
        metrics: {},
        message: '请先在 Chrome 登录 Google 账号',
      };
    });

    harness.triggerAlarm('google_ai_hub_auto_sync');

    await waitUntil(async () => {
      const s = await loadState();
      return !s.syncProgress.running && s.syncProgress.lastSyncedAt !== null;
    }, 10_000);

    const state = await loadState();
    assert.equal(state.syncProgress.autoSyncConsecutiveFailures, 0);
    assert.equal(state.syncProgress.autoSyncNextRetryAt, null);
    assert.equal(state.syncProgress.lastError, undefined);
  });

  it('收到 RESET_AUTO_SYNC_BACKOFF 消息后清空自动同步退避状态', async () => {
    const state = createInitialState();
    state.syncProgress.autoSyncConsecutiveFailures = 3;
    state.syncProgress.autoSyncNextRetryAt = Date.now() + 4 * 60 * 60_000;
    await saveState(state);

    const res = await harness.sendMessage({ type: 'RESET_AUTO_SYNC_BACKOFF' });
    assert.equal(res?.ok, true);

    const updated = await loadState();
    assert.equal(updated.syncProgress.autoSyncConsecutiveFailures, 0);
    assert.equal(updated.syncProgress.autoSyncNextRetryAt, null);
  });

  it('仅商店版在 onInstalled/onStartup 时注册 12 小时更新检查闹钟且不重复重建', async () => {
    harness.setStoreBuild(false);
    harness.triggerInstalled();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(harness.getAlarms().has('google_ai_hub_store_update_check'), false);

    harness.setStoreBuild(true);
    harness.triggerInstalled();
    await waitUntil(async () => harness.getAlarms().has('google_ai_hub_store_update_check'));
    assert.equal(
      harness.getAlarms().get('google_ai_hub_store_update_check')?.periodInMinutes,
      720
    );
    const createdAfterInstall = harness
      .getCreatedAlarms()
      .filter((a) => a.name === 'google_ai_hub_store_update_check').length;
    assert.equal(createdAfterInstall, 1);

    // 再次 onStartup 时已有 720m 闹钟，不应重置计时器
    harness.triggerStartup();
    await new Promise((r) => setTimeout(r, 30));
    const createdAfterStartup = harness
      .getCreatedAlarms()
      .filter((a) => a.name === 'google_ai_hub_store_update_check').length;
    assert.equal(createdAfterStartup, 1);
  });

  it('商店版定时闹钟与手动 CHECK_STORE_UPDATE 正确调用 requestUpdateCheck 并处理断网/限流/非商店版', async () => {
    // 非商店版返回 unsupported
    harness.setStoreBuild(false);
    const nonStoreRes = await harness.sendMessage({ type: 'CHECK_STORE_UPDATE' });
    assert.equal(nonStoreRes?.ok, true);
    assert.equal(nonStoreRes?.storeUpdate?.status, 'unsupported');
    assert.equal(harness.getUpdateCheckCalls(), 0);

    // 商店版定时闹钟触发
    harness.setStoreBuild(true);
    harness.setUpdateCheckHandler(async () => ({
      status: 'update_available',
      version: '1.2.4',
    }));
    harness.triggerAlarm('google_ai_hub_store_update_check');
    await waitUntil(async () => harness.getUpdateCheckCalls() === 1);

    // 手动检查返回 update_available + version
    const manualAvail = await harness.sendMessage({ type: 'CHECK_STORE_UPDATE' });
    assert.equal(manualAvail?.ok, true);
    assert.deepEqual(manualAvail?.storeUpdate, {
      status: 'update_available',
      version: '1.2.4',
    });

    // 手动检查返回 throttled
    harness.setUpdateCheckHandler(async () => ({ status: 'throttled', version: '' }));
    const manualThrottled = await harness.sendMessage({ type: 'CHECK_STORE_UPDATE' });
    assert.equal(manualThrottled?.ok, true);
    assert.equal(manualThrottled?.storeUpdate?.status, 'throttled');

    // 断网时直接返回 offline，不调用 requestUpdateCheck
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false },
    });
    try {
      const callsBeforeOffline = harness.getUpdateCheckCalls();
      const offlineRes = await harness.sendMessage({ type: 'CHECK_STORE_UPDATE' });
      assert.equal(offlineRes?.ok, true);
      assert.equal(offlineRes?.storeUpdate?.status, 'offline');
      assert.equal(harness.getUpdateCheckCalls(), callsBeforeOffline);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, 'navigator', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  it('onUpdateAvailable 在空闲时立即 reload，同步进行中则延后到同步完成后再 reload', async () => {
    harness.setStoreBuild(true);

    // 空闲时立即 reload
    harness.triggerUpdateAvailable('1.2.4');
    assert.equal(harness.getReloadCalls(), 1);

    // 同步进行中收到 onUpdateAvailable：先不中断同步，等同步结束并清理后台标签页后再 reload
    let releaseExtract!: () => void;
    let extractStarted = false;
    harness.setExtractHook(async (_tabId, benefitId) => {
      extractStarted = true;
      await new Promise<void>((resolve) => {
        releaseExtract = resolve;
      });
      return {
        benefitId,
        status: 'synced',
        metrics: { primaryText: 'ok', percent: 10 },
      };
    });

    const syncRes = await harness.sendMessage({ type: 'SYNC_SINGLE', benefitId: 'gemini' });
    assert.equal(syncRes?.ok, true);
    await waitUntil(async () => extractStarted);

    harness.triggerUpdateAvailable('');
    // 仍在同步中，尚未 reload；且空版本号不应返回魔术字符串 'pending'
    assert.equal(harness.getReloadCalls(), 1);
    const pendingRes = await harness.sendMessage({ type: 'CHECK_STORE_UPDATE' });
    assert.equal(pendingRes?.ok, true);
    assert.deepEqual(pendingRes?.storeUpdate, {
      status: 'update_available',
      version: undefined,
    });

    releaseExtract();
    await waitUntil(async () => harness.getReloadCalls() === 2);
    // 确保后台标签页已在 reload 前完成清理
    assert.equal(harness.getRemovedTabIds().length, 1);
  });
});
