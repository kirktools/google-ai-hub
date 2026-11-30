import { BENEFIT_CATALOG, PLAN_DEFINITIONS } from './plans';
import { computeUsagePace, type PaceWindowKind } from './pace';
import type {
  BenefitRecord,
  DesktopBridgeStatus,
  HubStorageState,
  PlanId,
  ProgressBarMode,
  SyncableBenefitId,
  SyncItemStatus,
} from './types';
import { getActivePlanId, getActiveResetDay, getDaysUntilReset } from './utils';

export const NATIVE_HOST_NAME = 'com.kirktools.google_ai_hub';
export const DESKTOP_SNAPSHOT_SCHEMA_VERSION = 1;

export interface SnapshotBarEntry {
  key: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  /** 线性时间节奏推算应剩余百分比（0-100） */
  expectedRemainingPercent?: number;
  /** 实际剩余 - 预期剩余（>0 预留，<0 透支） */
  paceDeltaPercent?: number;
}

export interface SnapshotQuotaGroup {
  title: string;
  bars: SnapshotBarEntry[];
  resetText?: string;
}

export interface SnapshotPlatformEntry {
  id: SyncableBenefitId;
  title: string;
  status: SyncItemStatus;
  /** 本次刷新失败且展示上次成功缓存时为 true */
  isCached: boolean;
  /** 最近一次成功同步时间戳（毫秒），失败绝不覆盖 */
  lastSuccessAt: number | null;
  /** 最近一次尝试同步时间戳（毫秒） */
  lastAttemptAt: number | null;
  summaryText: string;
  groups: SnapshotQuotaGroup[];
}

export interface DesktopSnapshotV1 {
  schemaVersion: 1;
  publisherId: string;
  exportedAt: number;
  plan: {
    id: PlanId;
    name: string;
    source: 'manual' | 'detected' | 'pending';
    resetDay: number | null;
    daysUntilReset: number | null;
  };
  progressBarMode: ProgressBarMode;
  showUsagePace: boolean;
  cardOrder: SyncableBenefitId[];
  platforms: Record<SyncableBenefitId, SnapshotPlatformEntry>;
}

const SYNCABLE_IDS: SyncableBenefitId[] = [
  'antigravity',
  'gemini',
  'google_one',
  'ai_studio',
  'flow',
  'colab',
  'notebooklm',
];

function clampPercent(n: number): number {
  return Math.min(100, Math.max(0, Math.round(n)));
}

/** 清理可能混入的邮箱、URL 或多余空白，确保快照严格只含结构化展示文本 */
function sanitizeShortText(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 120) : undefined;
}

function makeBar(
  key: string,
  label: string,
  usedPercent: number,
  paceSpec?: { resetInfo?: string; kind: PaceWindowKind; refMs?: number | null }
): SnapshotBarEntry {
  const used = clampPercent(usedPercent);
  const pace = paceSpec
    ? computeUsagePace(used, paceSpec.resetInfo, paceSpec.kind, paceSpec.refMs)
    : null;
  return {
    key,
    label,
    usedPercent: used,
    remainingPercent: 100 - used,
    ...(pace
      ? {
          expectedRemainingPercent: pace.expectedRemainingPercent,
          paceDeltaPercent: pace.deltaPercent,
        }
      : {}),
  };
}

function buildPlatformGroups(
  id: SyncableBenefitId,
  rec: BenefitRecord
): SnapshotQuotaGroup[] {
  const m = rec.metrics;
  const groups: SnapshotQuotaGroup[] = [];

  if (id === 'antigravity') {
    const geminiBars: SnapshotBarEntry[] = [];
    if (typeof m.percent === 'number') {
      geminiBars.push(
        makeBar('gemini_5h', '5 小时窗口', m.percent, {
          resetInfo: m.resetInfo,
          kind: '5h',
          refMs: rec.updatedAt,
        })
      );
    }
    if (typeof m.secondaryPercent === 'number') {
      geminiBars.push(
        makeBar('gemini_weekly', '每周限额', m.secondaryPercent, {
          resetInfo: m.resetInfo,
          kind: 'weekly',
          refMs: rec.updatedAt,
        })
      );
    }
    if (geminiBars.length > 0) {
      groups.push({
        title: 'Gemini 模型',
        bars: geminiBars,
        resetText: sanitizeShortText(m.resetInfo),
      });
    }

    const claudeBars: SnapshotBarEntry[] = [];
    if (m.extraBars && m.extraBars.length > 0) {
      m.extraBars.forEach((b, idx) => {
        const cleanLabel = b.label
          .replace(/^(?:Claude\s*\/\s*GPT)\s+/i, '')
          .replace(/已用$/, '');
        const kind: PaceWindowKind = /每周|weekly/i.test(cleanLabel) ? 'weekly' : '5h';
        claudeBars.push(
          makeBar(`claude_${idx}`, cleanLabel, b.percent, {
            resetInfo: m.secondaryResetInfo,
            kind,
            refMs: rec.updatedAt,
          })
        );
      });
    }
    if (claudeBars.length > 0) {
      groups.push({
        title: 'Claude / GPT 模型',
        bars: claudeBars,
        resetText: sanitizeShortText(m.secondaryResetInfo),
      });
    }
    return groups;
  }

  const bars: SnapshotBarEntry[] = [];
  if (typeof m.percent === 'number') {
    const labelMap: Record<Exclude<SyncableBenefitId, 'antigravity'>, string> = {
      gemini: '5 小时窗口',
      google_one: '云盘空间',
      ai_studio: '赠金余额',
      flow: '月度 Flow 点数',
      colab: '计算单元',
      notebooklm: '本日 AI 用量',
    };
    const primaryPace =
      id === 'gemini'
        ? { resetInfo: m.resetInfo, kind: '5h' as const, refMs: rec.updatedAt }
        : id === 'notebooklm'
          ? { resetInfo: m.resetInfo, kind: 'daily' as const, refMs: rec.updatedAt }
          : undefined;
    bars.push(makeBar('primary', labelMap[id], m.percent, primaryPace));
  }

  if (typeof m.secondaryPercent === 'number') {
    const secondaryMap: Partial<Record<SyncableBenefitId, string>> = {
      gemini: '每周限额',
      google_one: '本月 AI Credits',
      flow: '今日赠送点数',
      notebooklm: '每周限额',
    };
    const secondaryPace =
      id === 'gemini' || id === 'notebooklm'
        ? { resetInfo: m.resetInfo, kind: 'weekly' as const, refMs: rec.updatedAt }
        : undefined;
    bars.push(makeBar('secondary', secondaryMap[id] ?? '附加额度', m.secondaryPercent, secondaryPace));
  }

  if (bars.length > 0 || m.resetInfo) {
    groups.push({
      title: BENEFIT_CATALOG[id].title,
      bars,
      resetText: sanitizeShortText(m.resetInfo),
    });
  }

  return groups;
}

/**
 * 严格按字段白名单生成桌面共享快照（绝不包含 note、账号名/邮箱、URL、页面正文或 debugInfo）。
 */
export function buildDesktopSnapshot(state: HubStorageState): DesktopSnapshotV1 {
  const activePlanId = getActivePlanId(state);
  const activePlan = PLAN_DEFINITIONS[activePlanId];
  const planSource: 'manual' | 'detected' | 'pending' =
    state.settings.manualPlanOverride !== null
      ? 'manual'
      : state.planDetection.detectedPlanId !== null
        ? 'detected'
        : 'pending';
  const resetDay = getActiveResetDay(state);
  const daysUntilReset = getDaysUntilReset(resetDay);

  const orderedSyncable = state.settings.cardOrder.filter((id): id is SyncableBenefitId =>
    SYNCABLE_IDS.includes(id as SyncableBenefitId)
  );
  for (const id of SYNCABLE_IDS) {
    if (!orderedSyncable.includes(id)) orderedSyncable.push(id);
  }

  const platforms = {} as Record<SyncableBenefitId, SnapshotPlatformEntry>;
  for (const id of SYNCABLE_IDS) {
    const rec = state.benefits[id];
    const planMeta = activePlan.benefits[id];
    const isCached =
      rec.status === 'fallback' &&
      (rec.source === 'auto' || rec.source === 'manual') &&
      Boolean(rec.updatedAt);

    platforms[id] = {
      id,
      title: BENEFIT_CATALOG[id].title,
      status: rec.status,
      isCached,
      lastSuccessAt: rec.updatedAt ?? null,
      lastAttemptAt: rec.lastAttemptAt ?? rec.updatedAt ?? null,
      summaryText:
        sanitizeShortText(rec.metrics.primaryText) ?? planMeta.defaultSummary,
      groups: buildPlatformGroups(id, rec),
    };
  }

  return {
    schemaVersion: DESKTOP_SNAPSHOT_SCHEMA_VERSION,
    publisherId: state.desktopBridge.publisherId,
    exportedAt: Date.now(),
    plan: {
      id: activePlanId,
      name: planSource === 'pending' ? '待同步识别套餐' : activePlan.name,
      source: planSource,
      resetDay,
      daysUntilReset,
    },
    progressBarMode: state.settings.progressBarMode,
    showUsagePace: state.settings.showUsagePace,
    cardOrder: orderedSyncable,
    platforms,
  };
}

export async function hasNativeMessagingPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

export async function requestNativeMessagingPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.request({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

export async function removeNativeMessagingPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.remove({ permissions: ['nativeMessaging'] });
  } catch {
    return false;
  }
}

export interface NativeHostResponse {
  ok: boolean;
  code?: string;
  error?: string;
  exportedAt?: number;
  snapshotPath?: string;
}

export async function sendToNativeHost(
  message: Record<string, unknown>
): Promise<{ status: DesktopBridgeStatus; response?: NativeHostResponse; error?: string }> {
  try {
    const response = (await chrome.runtime.sendNativeMessage(
      NATIVE_HOST_NAME,
      message
    )) as NativeHostResponse | undefined;

    if (!response) {
      return { status: 'error', error: '本地桥接未返回响应' };
    }
    if (response.ok) {
      return { status: 'connected', response };
    }
    if (response.code === 'CONFLICT_OTHER_PROFILE') {
      return {
        status: 'conflict_other_profile',
        response,
        error: '检测到另一个 Chrome 配置文件正在发布快照，未覆盖现有文件',
      };
    }
    return {
      status: 'error',
      response,
      error: response.error || '本地桥接处理失败',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not found|forbidden|exited|specified native messaging host/i.test(msg)) {
      return {
        status: 'host_missing',
        error: '当前扩展无法连接本地桥接。macOS 用户可点击「绑定到 Mac」，在 App 中确认后再点「发布快照」。',
      };
    }
    return { status: 'error', error: msg };
  }
}
