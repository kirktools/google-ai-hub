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
    'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
  sky: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/70 dark:text-sky-300 dark:border-sky-800',
  indigo:
    'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800',
  violet:
    'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/70 dark:text-violet-300 dark:border-violet-800',
  amber:
    'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-800',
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
  const cooldownUntil = view === 'dashboard' && !syncProgress.running
    ? syncProgress.lastCooldownUntil
    : null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const cooldownRemainingMs = Math.max(0, (cooldownUntil ?? 0) - Math.max(nowMs, Date.now()));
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
    syncProgress.running && syncProgress.totalSteps > 0
      ? Math.round((syncProgress.currentStep / syncProgress.totalSteps) * 100)
      : 0;

  return (
    <header className="shrink-0 border-b border-slate-200/80 bg-white px-4 pb-3 pt-3.5 dark:border-slate-800/80 dark:bg-slate-900">
      {/* 顶部标题与操作栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <img
            src="icons/icon-128.png"
            alt="Google AI Hub"
            className="h-8 w-8 rounded-xl shadow-sm"
          />
          <div>
            <div className="flex items-center gap-1.5">
              <h1 className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-50">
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
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 transition hover:bg-emerald-500/25 active:scale-[0.97] dark:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/30"
                >
                  <ArrowUpCircle className="h-2.5 w-2.5" />
                  v{availableUpdateVersion}
                </button>
              ) : (
                <span
                  title={isEn ? '100% local — zero external uploads' : '纯本地运行，零外发请求'}
                  className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300"
                >
                  <ShieldCheck className="h-2.5 w-2.5" />
                  {isEn ? 'Local Only' : '本地安全'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {isEn ? 'Last sync: ' : '最近刷新尝试：'}
              {formatRelativeTime(syncProgress.lastSyncedAt, nowMs, locale)}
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
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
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
            className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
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
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-semibold ${badgeStyle}`}
              >
                {planSource === 'pending'
                  ? isEn
                    ? 'Pending Sync'
                    : '待同步识别套餐'
                  : plan.name}
              </span>
              <span className="text-[10px] text-slate-400 dark:text-slate-500">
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
                <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <CalendarClock className="h-3 w-3 text-indigo-500" />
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
              disabled={syncProgress.running || inCooldown}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                syncProgress.running
                  ? 'cursor-wait bg-indigo-500/80 text-white'
                  : inCooldown
                    ? 'cursor-not-allowed bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500'
                    : 'bg-indigo-600 text-white shadow-sm hover:bg-indigo-700 active:scale-[0.98]'
              }`}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncProgress.running ? 'animate-spin will-change-transform' : ''}`}
              />
              {syncProgress.running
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

          {syncProgress.running && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-indigo-600 dark:text-indigo-400">
                <span className="truncate">
                  {localizeMetricText(syncProgress.currentLabel, locale) ||
                    (isEn ? 'Syncing silently…' : '正在静默同步…')}
                </span>
                <span className="shrink-0 font-medium">{progressPercent}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-indigo-100 dark:bg-indigo-950">
                <div
                  className="h-full rounded-full bg-indigo-600 transition-[width] duration-300 dark:bg-indigo-400"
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
