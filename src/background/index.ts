import { BENEFIT_CATALOG, QUICK_SYNC_QUEUE } from '../shared/plans';
import {
  buildDesktopSnapshot,
  hasNativeMessagingPermission,
  sendToNativeHost,
} from '../shared/desktopSnapshot';
import {
  applyLocalAgyUsage,
  applyParsedSiteResult,
  isSyncProgressStale,
  loadState,
  normalizeState,
  saveState,
  STORAGE_KEY,
  updateDesktopBridgeState,
  updateSyncProgress,
  withStateLock,
} from '../shared/storage';
import type {
  HubStorageState,
  ParsedSiteResult,
  RuntimeMessage,
  RuntimeResponse,
  StoreUpdateCheckResult,
  SyncableBenefitId,
} from '../shared/types';
import { isChromeWebStoreBuild } from '../shared/updateCheck';
import {
  buildAccountUrl,
  computeExponentialBackoffMs,
  detectBenefitIdFromUrl,
  isNavigatorOffline,
  SINGLE_TAB_TIMEOUT_MS,
  SYNC_COOLDOWN_MS,
} from '../shared/utils';

const AUTO_SYNC_ALARM_NAME = 'google_ai_hub_auto_sync';
const STORE_UPDATE_CHECK_ALARM_NAME = 'google_ai_hub_store_update_check';
/** Chrome 应用商店版每 12 小时主动触发一次原生更新检查 */
const STORE_UPDATE_CHECK_INTERVAL_MINUTES = 12 * 60;
const MAX_RECENT_SYNC_TAB_IDS = 8;
/** 本机 agy-usage.json 在该时长内视为新鲜，批量/定时同步时直接复用免开后台标签页 */
const LOCAL_AGY_FRESH_MS = 10 * 60 * 1000;
/** 后台自动同步断网/全失败时指数退避上限：24 小时 */
const AUTO_SYNC_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;

let isSyncLocked = false;
let isSyncStarting = false;
let hasPendingStoreUpdate = false;
let pendingStoreUpdateVersion: string | undefined;
let activeSyncGeneration = 0;
let activeSyncTarget: SyncableBenefitId | undefined;
let activeSyncTabId: number | undefined;
const recentSyncTabIds = new Set<number>();

function markSyncTabId(tabId: number): void {
  activeSyncTabId = tabId;
  recentSyncTabIds.add(tabId);
  while (recentSyncTabIds.size > MAX_RECENT_SYNC_TAB_IDS) {
    const oldest = recentSyncTabIds.values().next().value;
    if (oldest === undefined) break;
    recentSyncTabIds.delete(oldest);
  }
}

function shouldIgnorePassiveParseResult(
  benefitId: SyncableBenefitId,
  senderTabId: number | undefined
): boolean {
  if (
    senderTabId !== undefined &&
    (senderTabId === activeSyncTabId || recentSyncTabIds.has(senderTabId))
  ) {
    return true;
  }
  return activeSyncTarget === benefitId;
}

/**
 * 在同步入口检查持久化 syncProgress.running 是否已卡死（如 Service Worker 重启、异常中断或历史脏状态）：
 * 若内存中无存活同步或已超过超时阈值，则原子重置为 running: false 后继续执行。
 */
async function reconcileStaleSyncProgress(nowMs = Date.now()): Promise<HubStorageState> {
  return withStateLock(async () => {
    const state = await loadState();
    if (
      !isSyncProgressStale(state.syncProgress, {
        inMemoryRunning: isSyncLocked,
        nowMs,
      })
    ) {
      return state;
    }

    if (isSyncLocked) {
      activeSyncGeneration += 1;
      isSyncLocked = false;
      activeSyncTarget = undefined;
      activeSyncTabId = undefined;
    }

    state.syncProgress = {
      ...state.syncProgress,
      running: false,
      mode: null,
      currentTargetId: null,
      currentLabel: '',
      startedAt: null,
      updatedAt: null,
    };
    await saveState(state);
    return state;
  });
}

/** 推送白名单脱敏快照到本地 Native Host（未开启或无权限时静默跳过，绝不阻断扩展主流程） */
async function pushDesktopSnapshot(
  forceTakeover = false
): Promise<{ ok: boolean; error?: string }> {
  const state = await loadState();
  if (!state.settings.desktopShareEnabled) {
    return { ok: false, error: '桌面共享未开启' };
  }

  const permitted = await hasNativeMessagingPermission();
  if (!permitted) {
    await updateDesktopBridgeState({
      status: 'permission_denied',
      lastError: '尚未授予 nativeMessaging 权限',
    });
    return { ok: false, error: '尚未授予 nativeMessaging 权限' };
  }

  const snapshot = buildDesktopSnapshot(state);
  const res = await sendToNativeHost({
    action: 'write_snapshot',
    publisherId: state.desktopBridge.publisherId,
    forceTakeover,
    snapshot,
  });

  await updateDesktopBridgeState({
    status: res.status,
    lastPushedAt: res.status === 'connected' ? Date.now() : state.desktopBridge.lastPushedAt,
    lastError: res.error,
  });

  return { ok: res.status === 'connected', error: res.error };
}

/** 清理本地桌面快照（关闭共享、切换账号或清空缓存时调用） */
async function clearDesktopSnapshot(): Promise<void> {
  const permitted = await hasNativeMessagingPermission();
  if (!permitted) return;
  const state = await loadState();
  await sendToNativeHost({
    action: 'clear_snapshot',
    publisherId: state.desktopBridge.publisherId,
  }).catch(() => {});
}

/** 检测本地 Native Host 连通性 */
async function pingDesktopHost(): Promise<{ ok: boolean; error?: string }> {
  const state = await loadState();
  if (!state.settings.desktopShareEnabled) {
    return { ok: false, error: '请先开启桌面共享开关' };
  }
  const permitted = await hasNativeMessagingPermission();
  if (!permitted) {
    await updateDesktopBridgeState({
      status: 'permission_denied',
      lastError: '尚未授予 nativeMessaging 权限',
    });
    return { ok: false, error: '尚未授予 nativeMessaging 权限' };
  }
  const res = await sendToNativeHost({ action: 'ping' });
  await updateDesktopBridgeState({
    status: res.status,
    lastError: res.error,
  });
  return { ok: res.status === 'connected', error: res.error };
}

/** 从本地 Native Host 反向拉取本机 agy-usage.json 并合并到 Chrome 扩展（失败或旧版宿主静默跳过） */
async function pullLocalAgyUsage(): Promise<{
  ok: boolean;
  updated: boolean;
  fetchedAt: number | null;
}> {
  const state = await loadState();
  if (!state.settings.desktopShareEnabled) {
    return { ok: false, updated: false, fetchedAt: null };
  }
  const permitted = await hasNativeMessagingPermission();
  if (!permitted) {
    return { ok: false, updated: false, fetchedAt: null };
  }

  const res = await sendToNativeHost({ action: 'read_agy_usage' });
  if (res.status !== 'connected' || !res.response?.available || !res.response.usage) {
    return {
      ok: res.status === 'connected',
      updated: false,
      fetchedAt: null,
    };
  }

  const { updated, fetchedAt } = await applyLocalAgyUsage(res.response.usage);
  return { ok: true, updated, fetchedAt };
}

/** 根据用户设置维护低频定时同步闹钟（最低 60 分钟，防止高频轮询） */
async function syncAutoAlarmSchedule(intervalMinutes: number): Promise<void> {
  await chrome.alarms.clear(AUTO_SYNC_ALARM_NAME);
  if (intervalMinutes >= 60) {
    chrome.alarms.create(AUTO_SYNC_ALARM_NAME, {
      periodInMinutes: intervalMinutes,
    });
  }
}

/** 仅为 Chrome 应用商店版维护 12 小时一次的原生更新检查闹钟 */
async function syncStoreUpdateAlarmSchedule(): Promise<void> {
  if (!isChromeWebStoreBuild()) {
    await chrome.alarms.clear(STORE_UPDATE_CHECK_ALARM_NAME);
    return;
  }
  const existing =
    typeof chrome.alarms.get === 'function'
      ? await chrome.alarms.get(STORE_UPDATE_CHECK_ALARM_NAME)
      : undefined;
  if (existing?.periodInMinutes === STORE_UPDATE_CHECK_INTERVAL_MINUTES) {
    return;
  }
  await chrome.alarms.clear(STORE_UPDATE_CHECK_ALARM_NAME);
  chrome.alarms.create(STORE_UPDATE_CHECK_ALARM_NAME, {
    periodInMinutes: STORE_UPDATE_CHECK_INTERVAL_MINUTES,
  });
}

/** 若商店新版已下载就绪且当前无进行中的同步任务，立即安全重载以应用更新 */
function maybeApplyPendingStoreUpdate(): boolean {
  if (!hasPendingStoreUpdate || isSyncLocked || isSyncStarting) {
    return false;
  }
  if (typeof chrome.runtime.reload !== 'function') {
    return false;
  }
  try {
    chrome.runtime.reload();
    hasPendingStoreUpdate = false;
    pendingStoreUpdateVersion = undefined;
    return true;
  } catch {
    // 若 reload 抛错则保留待更新标记，供下次安全时机重试
    return false;
  }
}

/** 通过 Chrome 原生 API 主动向应用商店请求一次更新检查 */
async function requestChromeStoreUpdateCheck(options?: {
  deferPendingReload?: boolean;
}): Promise<StoreUpdateCheckResult> {
  if (!isChromeWebStoreBuild() || typeof chrome.runtime.requestUpdateCheck !== 'function') {
    return { status: 'unsupported' };
  }
  void syncStoreUpdateAlarmSchedule().catch(() => {});
  if (hasPendingStoreUpdate) {
    const version = pendingStoreUpdateVersion;
    if (options?.deferPendingReload) {
      globalThis.setTimeout(() => {
        maybeApplyPendingStoreUpdate();
      }, 150);
    } else {
      maybeApplyPendingStoreUpdate();
    }
    return { status: 'update_available', version };
  }
  if (isNavigatorOffline()) {
    return { status: 'offline' };
  }
  try {
    const res = await chrome.runtime.requestUpdateCheck();
    return {
      status: res.status,
      version: res.version || undefined,
    };
  } catch {
    return { status: 'error' };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 识别浏览器网络/代理失败错误页（含断网、代理不可达、连接超时/重置、DNS 失败等场景） */
function isNetworkErrorTabUrl(url?: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.startsWith('chrome-error://') ||
    lower.startsWith('edge-error://') ||
    lower.startsWith('about:neterror')
  );
}

/** 是否为明确的网络/代理不可达错误（单次出现即可熔断本轮剩余站点） */
function isDefiniteNetworkErrorResult(result: ParsedSiteResult): boolean {
  if (result.status !== 'fallback') return false;
  return result.debugInfo?.reason === 'network_unreachable';
}

/** 是否属于可能由断网/代理异常导致的失败结果 */
function isNetworkFailureResult(result: ParsedSiteResult): boolean {
  if (result.status !== 'fallback') return false;
  const reason = result.debugInfo?.reason;
  return (
    reason === 'network_unreachable' ||
    reason === 'network_timeout' ||
    reason === 'content_script_unresponsive' ||
    reason === 'fallback_tab_sync_interrupted'
  );
}

function buildNetworkErrorResult(
  benefitId: SyncableBenefitId,
  targetUrl: string,
  reason: 'network_unreachable' | 'network_timeout'
): ParsedSiteResult {
  let host = 'unknown';
  try {
    host = new URL(targetUrl).hostname;
  } catch {
    // ignore
  }
  return {
    benefitId,
    status: 'fallback',
    metrics: {},
    debugInfo: { host, reason },
    message: '无法连接 Google 服务，请检查网络或代理连接',
  };
}

/** 等待指定 tab 加载完成或超时，返回是否在超时前加载完成 */
function waitForTabComplete(tabId: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(completed);
    };

    const onUpdated = (updatedTabId: number, info: chrome.tabs.TabChangeInfo) => {
      if (updatedTabId === tabId && info.status === 'complete') {
        finish(true);
      }
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);

    chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === 'complete') {
          finish(true);
        }
      })
      .catch(() => finish(false));
  });
}

/** 向指定 tab 中的 content script 发送提取请求（带指数退避重试，断网或错误页时快速退出） */
async function requestExtractionFromTab(
  tabId: number,
  benefitId: SyncableBenefitId
): Promise<ParsedSiteResult> {
  const maxAttempts = 4;
  let detectedNetworkUnreachable = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = (await chrome.tabs.sendMessage(tabId, {
        type: 'EXTRACT_PAGE_DATA',
        benefitId,
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;

      if (response?.ok && response.data) {
        return response.data;
      }
    } catch {
      if (isNavigatorOffline()) {
        detectedNetworkUnreachable = true;
        break;
      }
      try {
        const tab = await chrome.tabs.get(tabId);
        if (isNetworkErrorTabUrl(tab.url)) {
          detectedNetworkUnreachable = true;
          break;
        }
        if (tab.url && tab.url.toLowerCase().includes('accounts.google.com')) {
          return {
            benefitId,
            status: 'unauthenticated',
            metrics: {},
            message: '请先在 Chrome 登录 Google 账号',
          };
        }
      } catch {
        break;
      }
    }
    if (attempt < maxAttempts) {
      await sleep(450 * 2 ** (attempt - 1));
    }
  }

  let finalHost = 'unknown';
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isNetworkErrorTabUrl(tab.url)) {
      detectedNetworkUnreachable = true;
    }
    if (tab.url) finalHost = new URL(tab.url).hostname;
  } catch {
    // ignore
  }

  if (detectedNetworkUnreachable) {
    return {
      benefitId,
      status: 'fallback',
      metrics: {},
      debugInfo: {
        host: finalHost,
        reason: 'network_unreachable',
      },
      message: '无法连接 Google 服务，请检查网络或代理连接',
    };
  }

  return {
    benefitId,
    status: 'fallback',
    metrics: {},
    debugInfo: {
      host: finalHost,
      reason: 'content_script_unresponsive',
    },
    message: '未能从后台标签页读取到内容，可点击直达官网查看',
  };
}

/** 仅按白名单域名查询已打开的同平台标签页（绝不枚举其他无关网站标签页） */
const SYNC_URL_PATTERNS: Record<SyncableBenefitId, string[]> = {
  google_one: ['https://one.google.com/*'],
  ai_studio: [
    'https://console.cloud.google.com/billing*',
    'https://me.developers.google.com/*',
    'https://aistudio.google.com/*',
  ],
  flow: ['https://one.google.com/*ai/activity*', 'https://flow.google.com/*', 'https://labs.google/*'],
  colab: ['https://colab.research.google.com/*'],
  gemini: ['https://gemini.google.com/*'],
  notebooklm: ['https://notebook.google.com/*', 'https://notebooklm.google.com/*'],
  antigravity: ['https://antigravity.google.com/remote*'],
};

async function tryExtractFromExistingTab(
  benefitId: SyncableBenefitId
): Promise<ParsedSiteResult | null> {
  try {
    const tabs = await chrome.tabs.query({ url: SYNC_URL_PATTERNS[benefitId] });
    const matches = tabs.filter(
      (t) =>
        t.id !== undefined &&
        t.id !== activeSyncTabId &&
        t.url &&
        detectBenefitIdFromUrl(t.url) === benefitId
    );
    if (matches.length === 0) return null;

    // 对于 ai_studio，优先读取已打开的 console.cloud.google.com/billing 结算页（含 $300 + $10 精确余额）
    matches.sort((a, b) => {
      const score = (url?: string) => {
        if (!url) return 0;
        const lower = url.toLowerCase();
        if (lower.includes('console.cloud.google.com/billing') && lower.includes('credits')) return 3;
        if (lower.includes('console.cloud.google.com/billing')) return 2;
        if (lower.includes('me.developers.google.com')) return 1;
        return 0;
      };
      return score(b.url) - score(a.url);
    });

    for (const match of matches) {
      if (!match.id) continue;
      try {
        const response = (await chrome.tabs.sendMessage(match.id, {
          type: 'EXTRACT_PAGE_DATA',
          benefitId,
        } satisfies RuntimeMessage)) as RuntimeResponse | undefined;

        if (response?.ok && response.data && response.data.status !== 'fallback') {
          return response.data;
        }
      } catch {
        // 该标签可能未注入脚本，继续尝试下一个匹配标签
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 在临时标签页读取额度。其他站点可以复用同一个后台标签页。 */
async function syncSiteInReusableTab(
  benefitId: SyncableBenefitId,
  sharedTabId: number | undefined
): Promise<{ result: ParsedSiteResult; tabId: number | undefined }> {
  const accountUrl = buildAccountUrl(benefitId);
  const url = benefitId === 'antigravity'
    ? `${accountUrl}#google-ai-hub-background-sync`
    : accountUrl;
  let tabId = sharedTabId;

  try {
    if (tabId === undefined) {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
      if (tabId !== undefined) {
        markSyncTabId(tabId);
      }
    } else {
      markSyncTabId(tabId);
      await chrome.tabs.update(tabId, { url, active: false });
    }

    if (tabId === undefined) {
      throw new Error('无法创建后台标签页');
    }

    const tabCompleted = await waitForTabComplete(tabId, Math.floor(SINGLE_TAB_TIMEOUT_MS * 0.65));

    const currentTab = await chrome.tabs.get(tabId);
    if (isNetworkErrorTabUrl(currentTab.url) || isNavigatorOffline()) {
      return {
        tabId,
        result: buildNetworkErrorResult(benefitId, url, 'network_unreachable'),
      };
    }

    if (currentTab.url && currentTab.url.toLowerCase().includes('accounts.google.com')) {
      return {
        tabId,
        result: {
          benefitId,
          status: 'unauthenticated',
          metrics: {},
          message: '请先在 Chrome 登录 Google 账号',
        },
      };
    }

    await sleep(800);
    let result = await requestExtractionFromTab(tabId, benefitId);
    if (
      !tabCompleted &&
      result.status === 'fallback' &&
      result.debugInfo?.reason === 'content_script_unresponsive'
    ) {
      result = buildNetworkErrorResult(benefitId, url, 'network_timeout');
    }

    // 临时后台页偶尔会停在空面板，重新加载同一标签页一次（断网或代理不可达时不重试）。
    const reason = result.debugInfo?.reason;
    if (
      !isNavigatorOffline() &&
      !isDefiniteNetworkErrorResult(result) &&
      benefitId === 'antigravity' &&
      result.status === 'fallback' &&
      (reason === 'fallback_quota_rpc_empty' ||
        reason === 'fallback_quota_loading' ||
        reason === 'fallback_app_not_mounted')
    ) {
      await chrome.tabs.reload(tabId);
      const reloadCompleted = await waitForTabComplete(tabId, Math.floor(SINGLE_TAB_TIMEOUT_MS * 0.65));
      const reloadedTab = await chrome.tabs.get(tabId);
      if (isNetworkErrorTabUrl(reloadedTab.url) || isNavigatorOffline()) {
        return {
          tabId,
          result: buildNetworkErrorResult(benefitId, url, 'network_unreachable'),
        };
      }
      result = await requestExtractionFromTab(tabId, benefitId);
      if (
        !reloadCompleted &&
        result.status === 'fallback' &&
        result.debugInfo?.reason === 'content_script_unresponsive'
      ) {
        result = buildNetworkErrorResult(benefitId, url, 'network_timeout');
      }
    }

    // 如果解析器返回了二级精准数据页（例如 Cloud /billing -> /billing/<ID>/credits/all），自动在同标签页跟进一次
    if (result.redirectUrl) {
      await chrome.tabs.update(tabId, { url: result.redirectUrl, active: false });
      const redirectCompleted = await waitForTabComplete(tabId, Math.floor(SINGLE_TAB_TIMEOUT_MS * 0.75));
      const redirectedTab = await chrome.tabs.get(tabId);
      if (isNetworkErrorTabUrl(redirectedTab.url) || isNavigatorOffline()) {
        return {
          tabId,
          result: buildNetworkErrorResult(benefitId, result.redirectUrl, 'network_unreachable'),
        };
      }
      await sleep(2200);
      const redirectTargetUrl = result.redirectUrl;
      result = await requestExtractionFromTab(tabId, benefitId);
      if (
        !redirectCompleted &&
        result.status === 'fallback' &&
        result.debugInfo?.reason === 'content_script_unresponsive'
      ) {
        result = buildNetworkErrorResult(benefitId, redirectTargetUrl, 'network_timeout');
      }
    }

    return { tabId, result };
  } catch {
    return {
      tabId,
      result: {
        benefitId,
        status: 'fallback',
        metrics: {},
        debugInfo: { host: new URL(url).hostname, reason: 'fallback_tab_sync_interrupted' },
        message: '后台同步中断，可点击直达官网查看',
      },
    };
  }
}

async function computeNextAutoSyncBackoff(
  nowMs = Date.now(),
  existingState?: HubStorageState
): Promise<{ autoSyncConsecutiveFailures: number; autoSyncNextRetryAt: number }> {
  const state = existingState ?? (await loadState());
  const nextFailures = Math.min(16, (state.syncProgress.autoSyncConsecutiveFailures ?? 0) + 1);
  // 第 1 次失败即退避至常规间隔的 2 倍（如 60m -> 2h -> 4h -> 8h -> 16h -> 24h），确保真正跳过下一次定时轮询
  const baseMs = Math.max(60, state.settings.autoSyncIntervalMinutes || 60) * 60_000 * 2;
  const backoffMs = computeExponentialBackoffMs(nextFailures, baseMs, AUTO_SYNC_MAX_BACKOFF_MS);
  return {
    autoSyncConsecutiveFailures: nextFailures,
    autoSyncNextRetryAt: nowMs + backoffMs,
  };
}

async function runSyncQueue(
  targets: SyncableBenefitId[],
  mode: 'all' | 'single',
  trigger: 'manual' | 'auto' = 'manual'
): Promise<void> {
  if (isSyncLocked) return;

  // 定时自动同步在明确断网时直接跳过并指数退避，绝不创建后台标签页反复请求
  if (trigger === 'auto' && isNavigatorOffline()) {
    const backoff = await computeNextAutoSyncBackoff(Date.now());
    await updateSyncProgress(backoff);
    return;
  }

  const myGeneration = ++activeSyncGeneration;
  isSyncLocked = true;

  let reusableTabId: number | undefined;
  let syncedCount = 0;
  let webAttemptedCount = 0;
  let webSyncedCount = 0;
  let webNetworkFailCount = 0;
  let consecutiveNetworkFailures = 0;
  let abortedDueToNetwork = false;

  try {
    const startedAt = Date.now();

    await updateSyncProgress({
      running: true,
      mode,
      currentStep: 0,
      totalSteps: targets.length,
      currentTargetId: null,
      currentLabel: '准备开始同步…',
      startedAt,
      updatedAt: startedAt,
      lastError: undefined,
    });

    for (let i = 0; i < targets.length; i++) {
      if (activeSyncGeneration !== myGeneration) return;
      if (trigger === 'auto' && isNavigatorOffline()) {
        webAttemptedCount += 1;
        webNetworkFailCount += 1;
        abortedDueToNetwork = true;
        break;
      }
      const targetId = targets[i];
      const meta = BENEFIT_CATALOG[targetId];
      activeSyncTarget = targetId;

      await updateSyncProgress({
        running: true,
        mode,
        currentStep: i + 1,
        totalSteps: targets.length,
        currentTargetId: targetId,
        currentLabel: `正在同步 ${i + 1}/${targets.length}：${meta.title}`,
        updatedAt: Date.now(),
      });

      // Antigravity 优先尝试复用本机 agy-usage.json 缓存（由桌面 App / agy-plugin 高频刷新）
      let syncedFromLocalAgy = false;
      if (targetId === 'antigravity') {
        const localRes = await pullLocalAgyUsage().catch(() => ({
          ok: false,
          updated: false,
          fetchedAt: null,
        }));
        if (activeSyncGeneration !== myGeneration) return;
        const isFresh =
          localRes.fetchedAt !== null && Date.now() - localRes.fetchedAt <= LOCAL_AGY_FRESH_MS;
        if (localRes.ok && isFresh && (mode === 'all' || localRes.updated)) {
          syncedFromLocalAgy = true;
          syncedCount += 1;
        }
      }

      if (!syncedFromLocalAgy) {
        webAttemptedCount += 1;
        // Antigravity 只在扩展自己的临时标签页打开用量弹层。
        const existingResult =
          targetId === 'antigravity' ? null : await tryExtractFromExistingTab(targetId);
        if (activeSyncGeneration !== myGeneration) return;

        let finalResult: ParsedSiteResult;
        if (existingResult) {
          finalResult = existingResult;
          const { accountChanged } = await applyParsedSiteResult(existingResult);
          if (accountChanged) await clearDesktopSnapshot();
        } else {
          const { result, tabId } = await syncSiteInReusableTab(targetId, reusableTabId);
          reusableTabId = tabId;
          if (activeSyncGeneration !== myGeneration) return;
          finalResult = result;
          const { accountChanged } = await applyParsedSiteResult(result);
          if (accountChanged) await clearDesktopSnapshot();
        }

        if (finalResult.status === 'synced') {
          syncedCount += 1;
          webSyncedCount += 1;
          consecutiveNetworkFailures = 0;
        } else if (isNetworkFailureResult(finalResult)) {
          webNetworkFailCount += 1;
          consecutiveNetworkFailures += 1;
          // 明确检测到断网/代理不可达（如 chrome-error:// 或加载超时），或连续 2 个站点均网络无响应时，
          // 立即熔断剩余 Google 站点，不再逐一打开后台标签页反复请求
          if (isDefiniteNetworkErrorResult(finalResult) || consecutiveNetworkFailures >= 2) {
            abortedDueToNetwork = true;
            if (activeSyncGeneration === myGeneration) {
              activeSyncTarget = undefined;
            }
            break;
          }
        } else {
          consecutiveNetworkFailures = 0;
        }
      }
      if (activeSyncGeneration === myGeneration) {
        activeSyncTarget = undefined;
      }

      if (i < targets.length - 1) {
        await sleep(400);
      }
    }

    if (activeSyncGeneration !== myGeneration) return;

    const finishedAt = Date.now();
    const allWebFailed =
      abortedDueToNetwork ||
      (webAttemptedCount > 0 && webNetworkFailCount === webAttemptedCount);
    let backoffPatch: Partial<HubStorageState['syncProgress']> = {};
    if (webSyncedCount > 0) {
      backoffPatch = {
        autoSyncConsecutiveFailures: 0,
        autoSyncNextRetryAt: null,
      };
    } else if ((trigger === 'auto' || abortedDueToNetwork) && allWebFailed) {
      backoffPatch = await computeNextAutoSyncBackoff(finishedAt);
    }

    await updateSyncProgress({
      running: false,
      mode: null,
      currentStep: targets.length,
      totalSteps: targets.length,
      currentTargetId: null,
      currentLabel: abortedDueToNetwork ? '网络或代理不可达，已暂停本轮同步' : '同步完成',
      startedAt: null,
      updatedAt: finishedAt,
      ...(syncedCount > 0 || !allWebFailed ? { lastSyncedAt: finishedAt } : {}),
      // 仅用户手动点击「一键同步」才进入冷却；定时后台自动同步不锁死手动按钮
      ...(mode === 'all' && trigger === 'manual'
        ? { lastCooldownUntil: finishedAt + SYNC_COOLDOWN_MS }
        : {}),
      ...backoffPatch,
      lastError: abortedDueToNetwork
        ? '无法连接 Google 服务，请检查网络或代理连接'
        : undefined,
    });

    // 同步完成后若已开启桌面共享，静默推送白名单快照（失败绝不阻断同步结果）
    void pushDesktopSnapshot(false).catch(() => {});
  } catch (err) {
    if (activeSyncGeneration === myGeneration) {
      const now = Date.now();
      const backoffPatch =
        trigger === 'auto' ? await computeNextAutoSyncBackoff(now) : {};
      await updateSyncProgress({
        running: false,
        mode: null,
        currentTargetId: null,
        currentLabel: '',
        startedAt: null,
        updatedAt: now,
        ...backoffPatch,
        lastError: err instanceof Error ? err.message : '同步过程发生异常',
      });
    }
  } finally {
    // 整个队列完成后统一关闭这唯一一个临时后台标签页
    if (reusableTabId !== undefined) {
      try {
        await chrome.tabs.remove(reusableTabId);
      } catch {
        // 若用户已手动关闭，静默忽略
      }
    }
    if (activeSyncGeneration === myGeneration) {
      if (activeSyncTabId === reusableTabId) {
        activeSyncTabId = undefined;
      }
      isSyncLocked = false;
      activeSyncTarget = undefined;
      maybeApplyPendingStoreUpdate();
    }
  }
}

chrome.runtime.onMessage.addListener(
  (message: RuntimeMessage, sender, sendResponse: (res: RuntimeResponse) => void) => {
    if (!message || typeof message !== 'object') {
      return undefined;
    }

    if (message.type === 'PASSIVE_PARSE_RESULT') {
      if (shouldIgnorePassiveParseResult(message.payload.benefitId, sender.tab?.id)) {
        sendResponse({ ok: true });
        return undefined;
      }
      applyParsedSiteResult(message.payload)
        .then(async ({ accountChanged }) => {
          if (accountChanged) await clearDesktopSnapshot();
          void pushDesktopSnapshot(false).catch(() => {});
          sendResponse({ ok: true });
        })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === 'RECONCILE_SYNC_STATE') {
      reconcileStaleSyncProgress()
        .then(() => {
          sendResponse({ ok: true });
          if (hasPendingStoreUpdate) {
            globalThis.setTimeout(() => {
              maybeApplyPendingStoreUpdate();
            }, 0);
          }
        })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === 'RESET_AUTO_SYNC_BACKOFF') {
      updateSyncProgress({
        autoSyncConsecutiveFailures: 0,
        autoSyncNextRetryAt: null,
      })
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === 'CHECK_STORE_UPDATE') {
      requestChromeStoreUpdateCheck({ deferPendingReload: true })
        .then((storeUpdate) => sendResponse({ ok: true, storeUpdate }))
        .catch(() => sendResponse({ ok: false, storeUpdate: { status: 'error' } }));
      return true;
    }

    if (message.type === 'DESKTOP_BRIDGE_PUSH') {
      pushDesktopSnapshot(Boolean(message.forceTakeover))
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ ok: false, error: '推送本地快照失败' }));
      return true;
    }

    if (message.type === 'DESKTOP_BRIDGE_CLEAR') {
      clearDesktopSnapshot()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (message.type === 'DESKTOP_BRIDGE_PING') {
      pingDesktopHost()
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ ok: false, error: '检测本地桥接失败' }));
      return true;
    }

    if (message.type === 'DESKTOP_BRIDGE_PULL_AGY') {
      pullLocalAgyUsage()
        .then((res) => sendResponse({ ok: res.ok, updated: res.updated }))
        .catch(() => sendResponse({ ok: false, updated: false }));
      return true;
    }

    if (message.type === 'SYNC_ALL') {
      if (isSyncStarting) {
        sendResponse({ ok: false, error: '当前正在同步中，请稍候…' });
        return undefined;
      }
      isSyncStarting = true;
      reconcileStaleSyncProgress()
        .then((state) => {
          if (isSyncLocked || state.syncProgress.running) {
            sendResponse({ ok: false, error: '当前正在同步中，请稍候…' });
            return;
          }

          const now = Date.now();
          if (message.automatic && !message.force) {
            const nextRetryAt = state.syncProgress.autoSyncNextRetryAt ?? null;
            if (nextRetryAt !== null && now < nextRetryAt) {
              sendResponse({
                ok: false,
                error: '网络或代理异常退避中，请稍后重试或手动点击同步',
                cooldownRemainingMs: nextRetryAt - now,
              });
              return;
            }
          }

          const cooldownUntil = state.syncProgress.lastCooldownUntil ?? 0;
          if (!message.force && cooldownUntil > now) {
            sendResponse({
              ok: false,
              error: '为避免频繁刷新触发风控，请稍后再试',
              cooldownRemainingMs: cooldownUntil - now,
            });
            return;
          }

          void runSyncQueue(QUICK_SYNC_QUEUE, 'all', message.automatic ? 'auto' : 'manual');
          sendResponse({ ok: true });
        })
        .catch(() => sendResponse({ ok: false, error: '读取本地状态失败' }))
        .finally(() => {
          isSyncStarting = false;
          maybeApplyPendingStoreUpdate();
        });
      return true;
    }

    if (message.type === 'SYNC_SINGLE') {
      if (isSyncStarting) {
        sendResponse({ ok: false, error: '当前正在同步中，请稍候…' });
        return undefined;
      }
      isSyncStarting = true;
      reconcileStaleSyncProgress()
        .then((state) => {
          if (isSyncLocked || state.syncProgress.running) {
            sendResponse({ ok: false, error: '当前正在同步中，请稍候…' });
            return;
          }
          void runSyncQueue([message.benefitId], 'single');
          sendResponse({ ok: true });
        })
        .catch(() => sendResponse({ ok: false, error: '读取本地状态失败' }))
        .finally(() => {
          isSyncStarting = false;
          maybeApplyPendingStoreUpdate();
        });
      return true;
    }

    return undefined;
  }
);

// 低频定时同步 & 商店版 12 小时更新检查触发
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === STORE_UPDATE_CHECK_ALARM_NAME) {
    void requestChromeStoreUpdateCheck();
    return;
  }
  if (alarm.name !== AUTO_SYNC_ALARM_NAME) return;
  if (isSyncStarting) return;
  isSyncStarting = true;
  void reconcileStaleSyncProgress()
    .then(async (state) => {
      if (isSyncLocked || state.syncProgress.running) return;
      if (state.settings.autoSyncIntervalMinutes < 60) return;

      const now = Date.now();
      const nextRetryAt = state.syncProgress.autoSyncNextRetryAt ?? null;
      if (nextRetryAt !== null && now < nextRetryAt) {
        return;
      }

      if (isNavigatorOffline()) {
        const backoff = await computeNextAutoSyncBackoff(now, state);
        await updateSyncProgress(backoff);
        return;
      }

      void runSyncQueue(QUICK_SYNC_QUEUE, 'all', 'auto');
    })
    .finally(() => {
      isSyncStarting = false;
      maybeApplyPendingStoreUpdate();
    });
});

// 当 Chrome 应用商店新版下载就绪时，空闲立即应用，同步中则延后到同步完成后应用
chrome.runtime.onUpdateAvailable?.addListener((details) => {
  if (!isChromeWebStoreBuild()) return;
  hasPendingStoreUpdate = true;
  pendingStoreUpdateVersion = details?.version?.trim() || undefined;
  maybeApplyPendingStoreUpdate();
});

// 当用户在设置页修改定时同步间隔或展示偏好时，同步闹钟与桌面快照
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
  const next = normalizeState(changes[STORAGE_KEY].newValue);
  const prev = normalizeState(changes[STORAGE_KEY].oldValue);
  if (next.settings.autoSyncIntervalMinutes !== prev.settings.autoSyncIntervalMinutes) {
    void syncAutoAlarmSchedule(next.settings.autoSyncIntervalMinutes);
    if (
      (next.syncProgress.autoSyncConsecutiveFailures ?? 0) > 0 ||
      next.syncProgress.autoSyncNextRetryAt !== null
    ) {
      void updateSyncProgress({
        autoSyncConsecutiveFailures: 0,
        autoSyncNextRetryAt: null,
      }).catch(() => {});
    }
  }
  const displayChanged =
    next.settings.progressBarMode !== prev.settings.progressBarMode ||
    next.settings.showUsagePace !== prev.settings.showUsagePace ||
    next.settings.manualPlanOverride !== prev.settings.manualPlanOverride ||
    next.settings.manualResetDay !== prev.settings.manualResetDay ||
    next.settings.cardOrder.join(',') !== prev.settings.cardOrder.join(',');
  if (next.settings.desktopShareEnabled && displayChanged) {
    void pushDesktopSnapshot(false).catch(() => {});
  }
});

function initializeBackgroundSchedules(): void {
  void updateSyncProgress({
    running: false,
    mode: null,
    currentTargetId: null,
    startedAt: null,
    updatedAt: null,
  })
    .then((state) => syncAutoAlarmSchedule(state.settings.autoSyncIntervalMinutes))
    .catch(() => {});

  void syncStoreUpdateAlarmSchedule().catch(() => {});
}

chrome.runtime.onStartup.addListener(initializeBackgroundSchedules);

chrome.runtime.onInstalled.addListener(initializeBackgroundSchedules);
