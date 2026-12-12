import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import {
  applyLocalAgyUsage,
  applyParsedSiteResult,
  createInitialState,
  isSyncProgressStale,
  loadState,
  saveState,
  STORAGE_KEY,
  SYNC_STALE_TIMEOUT_MS,
  updateDesktopBridgeState,
  updateSettings,
  updateSyncProgress,
  withStateLock,
} from '../src/shared/storage';
import type { LocalAgyUsageRecord } from '../src/shared/desktopSnapshot';
import type { ParsedSiteResult } from '../src/shared/types';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function installMockChromeStorage(options: { getDelayMs?: number; setDelayMs?: number } = {}) {
  const store: Record<string, unknown> = {};
  let activeGets = 0;
  let maxConcurrentGets = 0;

  (globalThis as Record<string, unknown>).chrome = {
    storage: {
      local: {
        async get(key: string) {
          activeGets += 1;
          maxConcurrentGets = Math.max(maxConcurrentGets, activeGets);
          const wait = options.getDelayMs ?? 0;
          if (wait > 0) await delay(wait);
          activeGets -= 1;
          const value = store[key];
          return {
            [key]: value === undefined ? undefined : structuredClone(value),
          };
        },
        async set(items: Record<string, unknown>) {
          const wait = options.setDelayMs ?? 0;
          if (wait > 0) await delay(wait);
          for (const [k, v] of Object.entries(items)) {
            store[k] = structuredClone(v);
          }
        },
      },
    },
  };

  return {
    store,
    getMaxConcurrentGets: () => maxConcurrentGets,
  };
}

describe('storage 状态写入串行化与死锁判定', () => {
  let storageMock: ReturnType<typeof installMockChromeStorage>;

  beforeEach(() => {
    storageMock = installMockChromeStorage({ getDelayMs: 15, setDelayMs: 15 });
  });

  it('并发触发 updateSyncProgress(running: false) 与 applyParsedSiteResult(notebooklm) 不会倒覆盖 syncProgress', async () => {
    const initial = createInitialState();
    const prevSyncedAt = Date.now() - 3600_000;
    initial.syncProgress = {
      running: true,
      mode: 'all',
      currentStep: 7,
      totalSteps: 7,
      currentTargetId: 'notebooklm',
      currentLabel: '正在同步 7/7：NotebookLM',
      startedAt: Date.now() - 20_000,
      updatedAt: Date.now() - 1_000,
      lastSyncedAt: prevSyncedAt,
      lastCooldownUntil: null,
    };
    await saveState(initial);

    const finishedAt = Date.now();
    const passiveNotebookLm: ParsedSiteResult = {
      benefitId: 'notebooklm',
      status: 'synced',
      metrics: {
        primaryText: 'Gemini Notebook Pro · 当前已用 12% / 本周 4%',
        percent: 12,
        secondaryPercent: 4,
      },
    };

    // 同时发起「被动上报写回」与「主同步结束写回」，无锁时会互相读取旧快照导致 running 倒覆盖为 true
    await Promise.all([
      applyParsedSiteResult(passiveNotebookLm),
      updateSyncProgress({
        running: false,
        mode: null,
        currentStep: 7,
        totalSteps: 7,
        currentTargetId: null,
        currentLabel: '同步完成',
        startedAt: null,
        updatedAt: finishedAt,
        lastSyncedAt: finishedAt,
      }),
    ]);

    const finalState = await loadState();
    assert.equal(finalState.syncProgress.running, false);
    assert.equal(finalState.syncProgress.currentLabel, '同步完成');
    assert.equal(finalState.syncProgress.lastSyncedAt, finishedAt);
    assert.equal(finalState.syncProgress.startedAt, null);
    assert.equal(finalState.benefits.notebooklm.status, 'synced');
    assert.equal(finalState.benefits.notebooklm.metrics.percent, 12);

    // 反向顺序同样不会互相覆盖
    await updateSyncProgress({
      running: true,
      mode: 'all',
      currentStep: 7,
      totalSteps: 7,
      currentTargetId: 'notebooklm',
      currentLabel: '正在同步 7/7：NotebookLM',
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
    const finishedAt2 = finishedAt + 5_000;

    await Promise.all([
      updateSyncProgress({
        running: false,
        mode: null,
        currentStep: 7,
        totalSteps: 7,
        currentTargetId: null,
        currentLabel: '同步完成',
        startedAt: null,
        updatedAt: finishedAt2,
        lastSyncedAt: finishedAt2,
      }),
      applyParsedSiteResult({
        benefitId: 'notebooklm',
        status: 'synced',
        metrics: { primaryText: 'Gemini Notebook Pro · 当前已用 20%', percent: 20 },
      }),
    ]);

    const finalState2 = await loadState();
    assert.equal(finalState2.syncProgress.running, false);
    assert.equal(finalState2.syncProgress.lastSyncedAt, finishedAt2);
    assert.equal(finalState2.benefits.notebooklm.metrics.percent, 20);
    assert.equal(storageMock.getMaxConcurrentGets(), 1, '串行锁应保证同一时间最多只有一次读-改-写');
  });

  it('并发混合调用 settings / syncProgress / desktopBridge / benefit 更新均完整保留', async () => {
    await saveState(createInitialState());

    await Promise.all([
      updateSettings({
        theme: 'dark',
        autoSyncIntervalMinutes: 120,
        desktopShareEnabled: true,
      }),
      updateSyncProgress({ running: false, currentLabel: '同步完成', lastSyncedAt: 123456789 }),
      updateDesktopBridgeState({ status: 'connected', lastPushedAt: 987654321 }),
      applyParsedSiteResult({
        benefitId: 'gemini',
        status: 'synced',
        metrics: { primaryText: 'Gemini Pro 权益已激活 · 当前已用 25%', percent: 25 },
      }),
    ]);

    const state = await loadState();
    assert.equal(state.settings.theme, 'dark');
    assert.equal(state.settings.autoSyncIntervalMinutes, 120);
    assert.equal(state.settings.desktopShareEnabled, true);
    assert.equal(state.syncProgress.lastSyncedAt, 123456789);
    assert.equal(state.desktopBridge.status, 'connected');
    assert.equal(state.desktopBridge.lastPushedAt, 987654321);
    assert.equal(state.benefits.gemini.metrics.percent, 25);
    assert.equal(storageMock.getMaxConcurrentGets(), 1);
  });

  it('串行锁内单个任务抛错后不会阻塞后续写入', async () => {
    await saveState(createInitialState());

    await assert.rejects(
      withStateLock(async () => {
        throw new Error('simulated storage write failure');
      }),
      /simulated storage write failure/
    );

    const updated = await updateSettings({ theme: 'light' });
    assert.equal(updated.settings.theme, 'light');
    assert.equal((await loadState()).settings.theme, 'light');
  });

  it('isSyncProgressStale 正确识别离线脏锁、缺少时间戳及超时卡死状态', () => {
    const now = 1_800_000_000_000;
    const base = createInitialState().syncProgress;

    assert.equal(isSyncProgressStale({ ...base, running: false }, { nowMs: now }), false);

    // 内存中明确未在同步 -> 即使刚更新过也立即判定为脏状态
    assert.equal(
      isSyncProgressStale(
        { ...base, running: true, startedAt: now - 5_000, updatedAt: now - 1_000 },
        { inMemoryRunning: false, nowMs: now }
      ),
      true
    );

    // 内存中活跃且在 5 分钟内 -> 正常同步中
    assert.equal(
      isSyncProgressStale(
        { ...base, running: true, startedAt: now - 30_000, updatedAt: now - 10_000 },
        { inMemoryRunning: true, nowMs: now }
      ),
      false
    );

    // 缺少时间戳（旧版本遗留脏数据）-> 判定为已卡死
    assert.equal(
      isSyncProgressStale(
        { ...base, running: true, startedAt: null, updatedAt: null },
        { inMemoryRunning: true, nowMs: now }
      ),
      true
    );

    // 超过 5 分钟无进展 -> 判定为超时卡死
    assert.equal(
      isSyncProgressStale(
        {
          ...base,
          running: true,
          startedAt: now - SYNC_STALE_TIMEOUT_MS - 10_000,
          updatedAt: now - SYNC_STALE_TIMEOUT_MS,
        },
        { inMemoryRunning: true, nowMs: now }
      ),
      true
    );

    // 持久化快照读取后保持 STORAGE_KEY 可兼容旧字段
    assert.equal(STORAGE_KEY, 'google_ai_hub_state_v1');
  });

  it('navigator.locks.request 本身抛出 SecurityError 时降级执行一次，task 内部抛出 SecurityError 时直接透传不重入', async () => {
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const setMockLocks = (request: (name: string, cb: () => Promise<unknown>) => Promise<unknown>) => {
      Object.defineProperty(globalThis, 'navigator', {
        value: { locks: { request } },
        configurable: true,
        writable: true,
      });
    };

    try {
      // 场景 1：locks.request 本身抛 SecurityError（尚未进入回调）-> 降级为无锁执行一次 task
      setMockLocks(async () => {
        throw new DOMException('locks blocked by origin policy', 'SecurityError');
      });
      let fallbackCalls = 0;
      const fallbackResult = await withStateLock(async () => {
        fallbackCalls += 1;
        return 'ok-without-lock';
      });
      assert.equal(fallbackResult, 'ok-without-lock');
      assert.equal(fallbackCalls, 1);

      // 场景 2：已进入回调后 task 内部抛 SecurityError -> 直接透传异常，绝不二次执行 task
      setMockLocks(async (_name, cb) => cb());
      let innerCalls = 0;
      await assert.rejects(
        withStateLock(async () => {
          innerCalls += 1;
          throw new DOMException('inner task security error', 'SecurityError');
        }),
        (err: unknown) =>
          err instanceof DOMException &&
          err.name === 'SecurityError' &&
          err.message === 'inner task security error'
      );
      assert.equal(innerCalls, 1);
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  it('applyLocalAgyUsage 按白名单合并本机 AGY 额度且不倒退/不覆盖手动校准', async () => {
    const initial = createInitialState();
    await saveState(initial);

    const t1 = Date.now() - 120_000;
    const localUsage: LocalAgyUsageRecord = {
      schemaVersion: 1,
      source: 'agy_cli',
      fetchedAt: t1,
      lastAttemptAt: t1,
      lastErrorCode: null,
      platform: {
        id: 'antigravity',
        title: 'Google Antigravity',
        status: 'synced',
        isCached: false,
        lastSuccessAt: t1,
        lastAttemptAt: t1,
        summaryText: 'Gemini 5h 剩 76% · 每周剩 54%',
        groups: [
          {
            title: 'Gemini 模型',
            bars: [
              { key: 'gemini_5h', label: '5 小时窗口', usedPercent: 24, remainingPercent: 76 },
              { key: 'gemini_weekly', label: '每周限额', usedPercent: 46, remainingPercent: 54 },
            ],
            resetText: '5h 重置：3 小时后 · 每周重置：4 天 2 小时后',
          },
          {
            title: 'Claude / GPT 模型',
            bars: [
              { key: 'claude_5h', label: '5 小时窗口', usedPercent: 12, remainingPercent: 88 },
              { key: 'claude_weekly', label: '每周限额', usedPercent: 18, remainingPercent: 82 },
            ],
            resetText: '5h 重置：4 小时后 · 每周重置：5 天后',
          },
        ],
        source: 'agy_cli',
        sourceLabel: '本机 agy CLI',
      },
    };

    const first = await applyLocalAgyUsage(localUsage);
    assert.equal(first.updated, true);
    assert.equal(first.fetchedAt, t1);
    assert.equal(first.state.benefits.antigravity.status, 'synced');
    assert.equal(first.state.benefits.antigravity.updatedAt, t1);
    assert.equal(first.state.benefits.antigravity.metrics.percent, 24);
    assert.equal(first.state.benefits.antigravity.metrics.secondaryPercent, 46);
    assert.equal(
      first.state.benefits.antigravity.metrics.resetInfo,
      '5h 重置：3 小时后 · 每周重置：4 天 2 小时后'
    );
    assert.deepEqual(first.state.benefits.antigravity.metrics.extraBars, [
      { label: 'Claude / GPT 5 小时窗口已用', percent: 12 },
      { label: 'Claude / GPT 每周限额已用', percent: 18 },
    ]);
    assert.equal(
      first.state.benefits.antigravity.metrics.secondaryResetInfo,
      '5h 重置：4 小时后 · 每周重置：5 天后'
    );

    // 较旧或相同时间戳不能倒退覆盖
    const stale = await applyLocalAgyUsage({ ...localUsage, fetchedAt: t1 - 60_000 });
    assert.equal(stale.updated, false);
    assert.equal((await loadState()).benefits.antigravity.updatedAt, t1);

    // fallback 但保留有更新的自动同步缓存时，同样不能被更旧的 agy-usage.json 倒退覆盖
    const fallbackState = await loadState();
    fallbackState.benefits.antigravity.status = 'fallback';
    fallbackState.benefits.antigravity.source = 'auto';
    fallbackState.benefits.antigravity.updatedAt = t1 + 30_000;
    await saveState(fallbackState);

    const olderThanFallback = await applyLocalAgyUsage({ ...localUsage, fetchedAt: t1 + 10_000 });
    assert.equal(olderThanFallback.updated, false);
    assert.equal((await loadState()).benefits.antigravity.updatedAt, t1 + 30_000);

    // 手动校准期间绝不覆盖
    const manualState = await loadState();
    manualState.benefits.antigravity.source = 'manual';
    manualState.benefits.antigravity.manualOverride = { primaryText: '手动校准值', percent: 50 };
    await saveState(manualState);

    const newer = await applyLocalAgyUsage({ ...localUsage, fetchedAt: t1 + 60_000 });
    assert.equal(newer.updated, false);
    assert.equal((await loadState()).benefits.antigravity.source, 'manual');
  });
});
