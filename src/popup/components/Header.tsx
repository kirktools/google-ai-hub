import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpCircle,
  CalendarClock,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { localizeMetricText, useLocale } from '../../shared/i18n';
import type { PlanDefinition } from '../../shared/plans';
import { isSyncProgressStale } from '../../shared/storage';
import type { SyncProgressState, ThemeMode } from '../../shared/types';
import { formatCooldown, formatRelativeTime } from '../../shared/utils';

interface HeaderProps {
  plan: PlanDefinition;
  planSource: 'manual' | 'detected' | 'pending';
  daysUntilReset: number | null;
  resetDay: number | null;
  syncProgress: SyncProgressState;
  theme: ThemeMode;
  isDark: boolean;
  view: 'dashboard' | 'settings';
  availableUpdateVersion?: string | null;
  onOpenUpdateModal?: () => void;
  onToggleView: () => void;
  onToggleTheme: () => void;
  onSyncAll: () => void;
}

const PLAN_BADGE_STYLES: Record<string, string> = {
  slate:
    'bg-black/[0.05] text-[#1d1d1f] border-black/[0.08] dark:bg-white/[0.08] dark:text-[#f5f5f7] dark:border-white/[0.12]',
  sky: 'bg-sky-500/10 text-sky-700 border-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300 dark:border-sky-400/25',
  indigo:
    'bg-[#0071e3]/10 text-[#0071e3] border-[#0071e3]/20 dark:bg-[#2997ff]/15 dark:text-[#2997ff] dark:border-[#2997ff]/25',
  violet:
    'bg-violet-500/10 text-violet-700 border-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300 dark:border-violet-400/25',
  amber:
    'bg-amber-500/10 text-amber-700 border-amber-500/20 dark:bg-amber-400/15 dark:text-amber-300 dark:border-amber-400/25',
};

export function Header({
  plan,
  planSource,
  daysUntilReset,
  resetDay,
  syncProgress,
  theme,
  isDark,
  view,
  availableUpdateVersion,
  onOpenUpdateModal,
  onToggleView,
  onToggleTheme,
  onSyncAll,
}: HeaderProps) {
  const locale = useLocale();
  const isEn = locale === 'en';
  const badgeStyle =
    planSource === 'pending'
      ? PLAN_BADGE_STYLES.slate
      : PLAN_BADGE_STYLES[plan.badgeColor] ?? PLAN_BADGE_STYLES.indigo;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const effectiveNowMs = Math.max(nowMs, Date.now());
  const isRunning =
    syncProgress.running && !isSyncProgressStale(syncProgress, { nowMs: effectiveNowMs });
  const cooldownUntil = view === 'dashboard' && !isRunning
    ? syncProgress.lastCooldownUntil
    : null;
  const cooldownRemainingMs = Math.max(0, (cooldownUntil ?? 0) - effectiveNowMs);
  const inCooldown = cooldownRemainingMs > 0;

  // 只有显示冷却倒计时时才计时。此状态留在标题区，卡片无需随秒数重渲染。
  useEffect(() => {
    if (!cooldownUntil || cooldownUntil <= Date.now()) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= cooldownUntil) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);
  const progressPercent =
    isRunning && syncProgress.totalSteps > 0
      ? Math.round((syncProgress.currentStep / syncProgress.totalSteps) * 100)
      : 0;

  return (
    <header className="shrink-0 border-b border-black/[0.06] bg-white/85 px-4 pb-3 pt-3.5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-[#161618]/85">
      {/* 顶部标题与操作栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <img
            src="icons/icon-128.png"
            alt="Google AI Hub"
            className="h-8 w-8 rounded-[10px] shadow-sm"
          />
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="text-[14px] font-semibold tracking-[-0.015em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                Google AI Hub
              </h1>
              {availableUpdateVersion && onOpenUpdateModal ? (
                <button
                  type="button"
                  onClick={onOpenUpdateModal}
                  title={
                    isEn
                      ? `New version v${availableUpdateVersion} available — click to update`
                      : `发现新版本 v${availableUpdateVersion}，点击查看更新方式`
                  }
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 transition hover:bg-emerald-500/25 active:scale-[0.96] dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/30"
                >
                  <ArrowUpCircle className="h-2.5 w-2.5" />
                  v{availableUpdateVersion}
                </button>
              ) : (
                <span
                  title={isEn ? '100% local — zero external uploads' : '纯本地运行，零外发请求'}
                  className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                >
                  <ShieldCheck className="h-2.5 w-2.5" />
                  {isEn ? 'Local Only' : '本地安全'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#6e6e73] dark:text-[#8e8e93]">
              {isEn ? 'Last sync: ' : '最近刷新尝试：'}
              {formatRelativeTime(syncProgress.lastSyncedAt, effectiveNowMs, locale)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleTheme}
            title={
              isEn
                ? `Switch to ${isDark ? 'Light' : 'Dark'} (current: ${theme === 'system' ? 'System' : isDark ? 'Dark' : 'Light'})`
                : `切换到${isDark ? '浅色' : '深色'}（当前：${theme === 'system' ? '跟随系统' : isDark ? '深色' : '浅色'}）`
            }
            className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6e73] transition duration-150 hover:bg-black/[0.05] hover:text-[#1d1d1f] active:scale-[0.93] dark:text-[#8e8e93] dark:hover:bg-white/[0.08] dark:hover:text-[#f5f5f7]"
          >
            {isDark ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onToggleView}
            title={
              view === 'settings'
                ? isEn
                  ? 'Back to Dashboard'
                  : '返回看板'
                : isEn
                  ? 'Settings & Backup'
                  : '设置与备份'
            }
            className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6e73] transition duration-150 hover:bg-black/[0.05] hover:text-[#1d1d1f] active:scale-[0.93] dark:text-[#8e8e93] dark:hover:bg-white/[0.08] dark:hover:text-[#f5f5f7]"
          >
            {view === 'settings' ? (
              <ArrowLeft className="h-4 w-4" />
            ) : (
              <Settings className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* 看板模式下展示套餐总览与一键同步按钮 */}
      {view === 'dashboard' && (
        <div className="mt-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-semibold ${badgeStyle}`}
              >
                {planSource === 'pending'
                  ? isEn
                    ? 'Pending Sync'
                    : '待同步识别套餐'
                  : plan.name}
              </span>
              <span className="text-[10.5px] text-[#6e6e73] dark:text-[#8e8e93]">
                {planSource === 'manual'
                  ? isEn
                    ? 'Manual'
                    : '手动兜底'
                  : planSource === 'detected'
                    ? isEn
                      ? 'Auto'
                      : '自动识别'
                    : isEn
                      ? 'Click Sync'
                      : '点击右侧同步'}
              </span>
              {daysUntilReset !== null && resetDay !== null && (
                <span className="inline-flex items-center gap-1 rounded-full bg-black/[0.045] px-2 py-0.5 text-[11px] font-medium text-[#515154] dark:bg-white/[0.08] dark:text-[#d1d1d6]">
                  <CalendarClock className="h-3 w-3 text-[#0071e3] dark:text-[#2997ff]" />
                  {daysUntilReset === 0
                    ? isEn
                      ? 'Resets today'
                      : '今日重置'
                    : isEn
                      ? `Resets in ${daysUntilReset}d`
                      : `${daysUntilReset} 天后重置`}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={onSyncAll}
              disabled={isRunning || inCooldown}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition duration-150 ${
                isRunning
                  ? 'cursor-wait bg-[#0071e3]/80 text-white dark:bg-[#2997ff]/80'
                  : inCooldown
                    ? 'cursor-not-allowed bg-black/[0.05] text-[#8e8e93] dark:bg-white/[0.08] dark:text-[#636366]'
                    : 'bg-[#0071e3] text-white shadow-sm hover:bg-[#0077ed] active:scale-[0.96] dark:bg-[#2997ff] dark:hover:bg-[#4da9ff]'
              }`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRunning ? 'animate-spin will-change-transform' : ''}`}
              />
              {isRunning
                ? isEn
                  ? `Syncing ${syncProgress.currentStep}/${syncProgress.totalSteps}`
                  : `同步中 ${syncProgress.currentStep}/${syncProgress.totalSteps}`
                : inCooldown
                  ? isEn
                    ? `Wait ${formatCooldown(cooldownRemainingMs, locale)}`
                    : `冷却 ${formatCooldown(cooldownRemainingMs, locale)}`
                  : isEn
                    ? 'Sync All'
                    : '一键同步'}
            </button>
          </div>

          {isRunning && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#0071e3] dark:text-[#2997ff]">
                <span className="truncate">
                  {localizeMetricText(syncProgress.currentLabel, locale) ||
                    (isEn ? 'Syncing silently…' : '正在静默同步…')}
                </span>
                <span className="shrink-0 font-medium tabular-nums">{progressPercent}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/[0.1]">
                <div
                  className="h-full rounded-full bg-[#0071e3] transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] dark:bg-[#2997ff]"
                  style={{ width: `${Math.max(10, progressPercent)}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
