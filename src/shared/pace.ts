export type PaceWindowKind = '5h' | 'daily' | 'weekly';

export interface UsagePaceInfo {
  /** 按线性时间节奏推算当前应剩余百分比（0-100） */
  expectedRemainingPercent: number;
  /** 按线性时间节奏推算当前应已用百分比（0-100） */
  expectedUsedPercent: number;
  /** 实际剩余 - 预期剩余（>0 表示预留，<0 表示透支，保留 1 位小数） */
  deltaPercent: number;
  status: 'reserve' | 'overdraft';
}

const WINDOW_DURATION_MS: Record<PaceWindowKind, number> = {
  '5h': 5 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

/** 解析相对倒计时文本（如 "2 小时 13 分后" / "5 天 9 小时后" / "3 hours, 27 minutes"）为毫秒 */
function parseDurationMs(segment: string): number | null {
  let totalMs = 0;
  let matched = false;

  const days = segment.match(/(\d+)\s*(?:天|days?)/i);
  if (days) {
    totalMs += Number(days[1]) * 24 * 60 * 60 * 1000;
    matched = true;
  }
  const hours = segment.match(/(\d+)\s*(?:小时|hours?|hrs?)/i);
  if (hours) {
    totalMs += Number(hours[1]) * 60 * 60 * 1000;
    matched = true;
  }
  const mins = segment.match(/(\d+)\s*(?:分钟?|minutes?|mins?)/i);
  if (mins) {
    totalMs += Number(mins[1]) * 60 * 1000;
    matched = true;
  }
  const secs = segment.match(/(\d+)\s*(?:秒|seconds?|secs?)/i);
  if (secs) {
    totalMs += Number(secs[1]) * 1000;
    matched = true;
  }

  return matched ? totalMs : null;
}

/** 解析具体重置时间点（如 "11月30日17:11" 或 "23:11"）相对于 referenceMs 的剩余毫秒数 */
function parseAbsoluteResetRemainingMs(segment: string, referenceMs: number): number | null {
  const refDate = new Date(referenceMs);

  // 1. M月D日 HH:MM（如 "11月30日17:11"）
  const mdTime = segment.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2}):(\d{2})/);
  if (mdTime) {
    const month = Number(mdTime[1]) - 1;
    const day = Number(mdTime[2]);
    const hour = Number(mdTime[3]);
    const minute = Number(mdTime[4]);
    let target = new Date(refDate.getFullYear(), month, day, hour, minute, 0, 0);
    // 跨年处理（如 12 月底看到 1 月初）
    if (target.getTime() < referenceMs - 24 * 60 * 60 * 1000) {
      target = new Date(refDate.getFullYear() + 1, month, day, hour, minute, 0, 0);
    }
    return Math.max(0, target.getTime() - referenceMs);
  }

  // 2. 纯时钟 HH:MM（如 "23:11" / "7:43"）
  const hhmm = segment.match(/(?:^|[:：\s])(\d{1,2}):(\d{2})(?:\b|$)/);
  if (hhmm) {
    const hour = Number(hhmm[1]);
    const minute = Number(hhmm[2]);
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      const target = new Date(
        refDate.getFullYear(),
        refDate.getMonth(),
        refDate.getDate(),
        hour,
        minute,
        0,
        0
      );
      if (target.getTime() <= referenceMs) {
        target.setDate(target.getDate() + 1);
      }
      return Math.max(0, target.getTime() - referenceMs);
    }
  }

  return null;
}

/** 从 resetInfo 文本中按窗口类型拆分对应重置片段 */
function extractResetSegment(resetInfo: string, kind: PaceWindowKind): string | null {
  const parts = resetInfo
    .split(/[·•\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (kind === 'weekly') {
    return parts.find((p) => /每周|weekly/i.test(p)) ?? null;
  }
  if (kind === '5h') {
    return (
      parts.find((p) => /5\s*h|5\s*小时|当前窗口|current/i.test(p)) ??
      (parts.length === 1 && !/每周|weekly/i.test(parts[0]) ? parts[0] : null)
    );
  }
  return (
    parts.find((p) => /每日|今日|本日|当前|daily/i.test(p)) ??
    (parts.length === 1 && !/每周|weekly/i.test(parts[0]) ? parts[0] : null)
  );
}

/**
 * 根据已用百分比、resetInfo 文本与窗口周期计算用量节奏（预留 / 透支）。
 * - 实际剩余 > 线性时间剩余 => 预留（用得比时间慢，有余量）
 * - 实际剩余 < 线性时间剩余 => 透支（用得比时间快，需要注意节奏）
 */
export function computeUsagePace(
  usedPercent: number | undefined,
  resetInfo: string | undefined,
  kind: PaceWindowKind,
  referenceMs?: number | null
): UsagePaceInfo | null {
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent) || !resetInfo) {
    return null;
  }

  const segment = extractResetSegment(resetInfo, kind);
  if (!segment) return null;

  const refTime = referenceMs && referenceMs > 0 ? referenceMs : Date.now();
  const rawRemainingAtRef =
    parseDurationMs(segment) ?? parseAbsoluteResetRemainingMs(segment, refTime);
  if (rawRemainingAtRef === null) return null;

  const windowMs = WINDOW_DURATION_MS[kind];
  // 将参考时间推演到当前时刻，避免缓存半小时后节奏线失真
  const resetAtMs = refTime + rawRemainingAtRef;
  const remainingNowMs = Math.max(0, Math.min(windowMs, resetAtMs - Date.now()));

  const expectedRemaining = (remainingNowMs / windowMs) * 100;
  const expectedUsed = 100 - expectedRemaining;
  const actualRemaining = Math.max(0, Math.min(100, 100 - usedPercent));
  const rawDelta = actualRemaining - expectedRemaining;
  const roundedDelta = Math.round(rawDelta * 10) / 10;

  return {
    expectedRemainingPercent: Math.round(expectedRemaining * 10) / 10,
    expectedUsedPercent: Math.round(expectedUsed * 10) / 10,
    deltaPercent: roundedDelta,
    status: roundedDelta >= 0 ? 'reserve' : 'overdraft',
  };
}
