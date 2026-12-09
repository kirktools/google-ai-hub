import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildDesktopSnapshot, DESKTOP_SNAPSHOT_SCHEMA_VERSION } from '../src/shared/desktopSnapshot';
import {
  computeUsagePace,
  formatResetInfoWithExpiry,
  hasExpiredResetWindow,
  inspectResetWindow,
} from '../src/shared/pace';
import { createInitialState } from '../src/shared/storage';
import type { BenefitRecord } from '../src/shared/types';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

describe('pace 用量节奏计算与过期快照处理', () => {
  it('线上故障复现（21 小时前快照）：5h 窗口已过期不再算出 70.0% 虚假预留，每周限额按快照时刻对齐不漂移', () => {
    const updatedAt = Date.UTC(2026, 11, 8, 21, 0, 0);
    const now21hLater = updatedAt + 21 * HOUR_MS;
    const resetInfo = '5h 重置：10 分后 · 每周重置：4 天 17 小时后';

    // 1. 5h 窗口（采样时 10 分后重置，21 小时后早已过期）：必须返回 null，不能钳位为 0% 算出 70.0% 预留
    const fiveHourWindow = inspectResetWindow(resetInfo, '5h', updatedAt, now21hLater);
    assert.ok(fiveHourWindow);
    assert.equal(fiveHourWindow.expired, true);
    assert.equal(fiveHourWindow.resetAtMs, updatedAt + 10 * MINUTE_MS);

    const fiveHourPaceExpired = computeUsagePace(30, resetInfo, '5h', updatedAt, now21hLater);
    assert.equal(fiveHourPaceExpired, null);

    // 对比：在快照刚采样的时刻（尚未过重置点），5h 窗口（剩 70%、10 分后重置）正常给出节奏
    const fiveHourPaceAtSample = computeUsagePace(30, resetInfo, '5h', updatedAt, updatedAt);
    assert.ok(fiveHourPaceAtSample);
    assert.equal(fiveHourPaceAtSample.expectedRemainingPercent, 3.3);
    assert.equal(fiveHourPaceAtSample.deltaPercent, 66.7);
    assert.equal(fiveHourPaceAtSample.status, 'reserve');

    // 2. 每周限额（采样时剩 54%、4 天 17 小时=113h 后重置）：
    //    采样时刻应剩余 113 / 168 = 67.3%，实际剩余 54%，应为 13.3% 透支；
    //    滞后 21 小时后仍对齐采样时刻，保持 -13.3%（绝不漂移为 0.9% 透支或翻转成虚假预留）
    const weeklyAtSample = computeUsagePace(46, resetInfo, 'weekly', updatedAt, updatedAt);
    const weekly21hLater = computeUsagePace(46, resetInfo, 'weekly', updatedAt, now21hLater);
    const weekly48hLater = computeUsagePace(46, resetInfo, 'weekly', updatedAt, updatedAt + 48 * HOUR_MS);

    assert.ok(weeklyAtSample);
    assert.equal(weeklyAtSample.expectedRemainingPercent, 67.3);
    assert.equal(weeklyAtSample.deltaPercent, -13.3);
    assert.equal(weeklyAtSample.status, 'overdraft');

    assert.deepEqual(weekly21hLater, weeklyAtSample);
    assert.deepEqual(weekly48hLater, weeklyAtSample);

    // 3. 若快照超过每周重置点（4 天 17 小时后），每周节奏也应返回 null
    const weeklyExpired = computeUsagePace(46, resetInfo, 'weekly', updatedAt, updatedAt + 5 * DAY_MS);
    assert.equal(weeklyExpired, null);
  });

  it('精确边界：nowMs === resetAtMs 视为已过期返回 null，resetAtMs - 1 毫秒仍有效', () => {
    const updatedAt = Date.UTC(2026, 11, 9, 10, 0, 0);
    const resetInfo = '5h 重置：1 小时后';
    const resetAtMs = updatedAt + 1 * HOUR_MS;

    assert.equal(computeUsagePace(20, resetInfo, '5h', updatedAt, resetAtMs), null);
    assert.equal(computeUsagePace(20, resetInfo, '5h', updatedAt, resetAtMs + 1), null);

    const justBefore = computeUsagePace(20, resetInfo, '5h', updatedAt, resetAtMs - 1);
    assert.ok(justBefore);
    assert.equal(justBefore.expectedRemainingPercent, 20);
    assert.equal(justBefore.deltaPercent, 60);
    assert.equal(justBefore.status, 'reserve');
  });

  it('绝对时间点格式（Gemini / NotebookLM 的 HH:MM 与 M月D日HH:MM）在跨过重置点后返回 null', () => {
    const updatedAt = new Date(2026, 10, 25, 20, 0, 0).getTime(); // 11月25日 20:00
    const resetInfo = '当前窗口重置：23:00 · 每周限额重置：11月30日20:00';

    // 未过期（11月25日 21:00）：5h 窗口按采样时刻剩余 3h/5h = 60%
    const beforeReset = new Date(2026, 10, 25, 21, 0, 0).getTime();
    const pace5h = computeUsagePace(30, resetInfo, '5h', updatedAt, beforeReset);
    assert.ok(pace5h);
    assert.equal(pace5h.expectedRemainingPercent, 60);
    assert.equal(pace5h.deltaPercent, 10);
    assert.equal(pace5h.status, 'reserve');

    // 跨过 23:00 后（11月25日 23:05）：5h 窗口过期返回 null
    const after5hReset = new Date(2026, 10, 25, 23, 5, 0).getTime();
    assert.equal(computeUsagePace(30, resetInfo, '5h', updatedAt, after5hReset), null);

    // 跨过 11月30日 20:00 后：每周限额也过期返回 null
    const afterWeeklyReset = new Date(2026, 10, 30, 20, 5, 0).getTime();
    assert.equal(computeUsagePace(40, resetInfo, 'weekly', updatedAt, afterWeeklyReset), null);
  });

  it('hasExpiredResetWindow 与 formatResetInfoWithExpiry 正确识别过期窗口并替换误导性静态倒计时', () => {
    const updatedAt = Date.UTC(2026, 11, 8, 21, 0, 0);
    const now21hLater = updatedAt + 21 * HOUR_MS;
    const rawReset = '5h 重置：10 分后 · 每周重置：4 天 17 小时后';

    const antigravityRecord: BenefitRecord = {
      id: 'antigravity',
      status: 'synced',
      source: 'auto',
      updatedAt,
      metrics: {
        percent: 30,
        secondaryPercent: 46,
        resetInfo: rawReset,
      },
    };

    assert.equal(hasExpiredResetWindow(antigravityRecord, updatedAt + 5 * MINUTE_MS), false);
    assert.equal(hasExpiredResetWindow(antigravityRecord, now21hLater), true);

    // 非滚动窗口平台（如 ai_studio）不误报为窗口过期
    const aiStudioRecord: BenefitRecord = {
      id: 'ai_studio',
      status: 'synced',
      source: 'auto',
      updatedAt,
      metrics: { resetInfo: '试用剩 1 天' },
    };
    assert.equal(hasExpiredResetWindow(aiStudioRecord, updatedAt + 5 * DAY_MS), false);

    // 中文文案替换过期 5h 片段，保留未过期的每周片段
    const zhDisplay = formatResetInfoWithExpiry(
      rawReset,
      ['5h', 'weekly'],
      updatedAt,
      (seg) => seg,
      now21hLater,
      'zh'
    );
    assert.equal(zhDisplay.hasExpired, true);
    assert.equal(zhDisplay.text, '5h 窗口已重置（待刷新） · 每周重置：4 天 17 小时后');

    // 英文文案替换过期片段
    const enDisplay = formatResetInfoWithExpiry(
      rawReset,
      ['5h', 'weekly'],
      updatedAt,
      (seg) => seg.replace('每周重置：4 天 17 小时后', 'Weekly reset: in 4d 17h'),
      now21hLater,
      'en'
    );
    assert.equal(enDisplay.hasExpired, true);
    assert.equal(enDisplay.text, '5h window reset (refresh) · Weekly reset: in 4d 17h');

    // 未过期时保持原样
    const freshDisplay = formatResetInfoWithExpiry(
      rawReset,
      ['5h', 'weekly'],
      updatedAt,
      (seg) => seg,
      updatedAt + 2 * MINUTE_MS,
      'zh'
    );
    assert.equal(freshDisplay.hasExpired, false);
    assert.equal(freshDisplay.text, rawReset);
  });

  it('buildDesktopSnapshot 保持 schema v1 向后兼容，并在导出过期快照时过滤已过期窗口的虚假节奏', () => {
    const state = createInitialState();
    const updatedAt = Date.now() - 21 * HOUR_MS;
    state.benefits.antigravity = {
      ...state.benefits.antigravity,
      status: 'synced',
      source: 'auto',
      updatedAt,
      metrics: {
        primaryText: 'Gemini 5h 剩 70% · 每周剩 54%',
        percent: 30,
        secondaryPercent: 46,
        resetInfo: '5h 重置：10 分后 · 每周重置：4 天 17 小时后',
      },
    };

    const snapshot = buildDesktopSnapshot(state);
    assert.equal(snapshot.schemaVersion, DESKTOP_SNAPSHOT_SCHEMA_VERSION);
    assert.equal(snapshot.schemaVersion, 1);

    const bars = snapshot.platforms.antigravity.groups[0]?.bars ?? [];
    assert.equal(bars.length, 2);

    const bar5h = bars.find((b) => b.key === 'gemini_5h');
    const barWeekly = bars.find((b) => b.key === 'gemini_weekly');
    assert.ok(bar5h);
    assert.ok(barWeekly);

    // 5h 窗口已过期：不再写入虚假 expectedRemainingPercent=0 / paceDeltaPercent=70
    assert.equal(bar5h.expectedRemainingPercent, undefined);
    assert.equal(bar5h.paceDeltaPercent, undefined);

    // 每周限额未跨重置点：保持按采样时刻计算的真实节奏 -13.3%
    assert.equal(barWeekly.expectedRemainingPercent, 67.3);
    assert.equal(barWeekly.paceDeltaPercent, -13.3);

    // 桌面快照的 resetText 也应同步把已过期窗口替换为待刷新文案
    assert.equal(
      snapshot.platforms.antigravity.groups[0]?.resetText,
      '5h 窗口已重置（待刷新） · 每周重置：4 天 17 小时后'
    );
  });
});
