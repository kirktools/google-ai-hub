import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BellRing } from 'lucide-react';
import { LocaleContext, localizeMetricText, resolveLocale } from '../shared/i18n';
import { getBenefitCatalog, getPlanDefinition } from '../shared/plans';
import {
  checkForUpdate,
  dismissUpdateNotice,
  type UpdateCheckResult,
} from '../shared/updateCheck';
import {
  createInitialState,
  loadState,
  normalizeState,
  saveManualCalibration,
  STORAGE_KEY,
  updateSettings,
} from '../shared/storage';
import type {
  BenefitId,
  BenefitMetrics,
  HubStorageState,
  RuntimeMessage,
  RuntimeResponse,
  SyncableBenefitId,
  ThemeMode,
  UserSettings,
} from '../shared/types';
import {
  buildAccountUrl,
  formatCooldown,
  getActivePlanId,
  getActiveResetDay,
  getDaysUntilReset,
  WASTE_ALERT_DAYS_THRESHOLD,
} from '../shared/utils';
import { CalibrateModal } from './components/CalibrateModal';
import { EcosystemCard } from './components/EcosystemCard';
import { Header } from './components/Header';
import { SettingsView } from './components/SettingsView';
import { UpdateModal } from './components/UpdateModal';
import { PLATFORM_CARD_REGISTRY } from './components/cards';
import {
  ProgressBarModeContext,
  ShowUsagePaceContext,
} from './components/cards/UsageBar';

export function App() {
  const [state, setState] = useState<HubStorageState>(() => createInitialState());
  const [view, setView] = useState<'dashboard' | 'settings'>('dashboard');
  const [calibratingId, setCalibratingId] = useState<BenefitId | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [, setRelativeTime] = useState(() => Date.now());
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [pendingTheme, setPendingTheme] = useState<ThemeMode | null>(null);
  const theme = pendingTheme ?? state.settings.theme;
  const isDark = theme === 'dark' || (theme === 'system' && systemDark);
  const locale = resolveLocale(state.settings.language);
  const isEn = locale === 'en';
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const hasAutoSyncedRef = useRef(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3200);
  };

  // 初始化读取、storage 变更订阅，以及「从未同步过」时自动触发首次同步
  useEffect(() => {
    void loadState().then((loaded) => {
      setState(loaded);
      if (
        !hasAutoSyncedRef.current &&
        loaded.syncProgress.lastSyncedAt === null &&
        !loaded.syncProgress.running
      ) {
        hasAutoSyncedRef.current = true;
        void chrome.runtime
          .sendMessage({ type: 'SYNC_ALL', automatic: true } satisfies RuntimeMessage)
          .catch(() => {
            // 静默忽略后台尚未唤醒时的偶发错误
          });
      }
    });

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName === 'local' && changes[STORAGE_KEY]) {
        setState(normalizeState(changes[STORAGE_KEY].newValue));
      }
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  // 卡片的更新时间和用量节奏只需按分钟刷新。
  useEffect(() => {
    const timer = window.setInterval(() => setRelativeTime(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // 启动时低频静默检查 GitHub Releases 新版本（12 小时缓存）
  useEffect(() => {
    void checkForUpdate(false).then((res) => {
      if (res) setUpdateInfo(res);
    });
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const updateSystemTheme = () => setSystemDark(media.matches);
    updateSystemTheme();
    media.addEventListener('change', updateSystemTheme);
    return () => media.removeEventListener('change', updateSystemTheme);
  }, []);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.lang = isEn ? 'en' : 'zh-CN';
  }, [isDark, isEn]);

  const activePlanId = getActivePlanId(state);
  const activePlan = getPlanDefinition(activePlanId, locale);
  const benefitCatalog = useMemo(() => getBenefitCatalog(locale), [locale]);
  const planSource: 'manual' | 'detected' | 'pending' =
    state.settings.manualPlanOverride !== null
      ? 'manual'
      : state.planDetection.detectedPlanId !== null
        ? 'detected'
        : 'pending';
  const activeResetDay = getActiveResetDay(state);
  const daysUntilReset = getDaysUntilReset(activeResetDay);

  // 月度防浪费提醒：距离重置 <= 5 天且套餐包含按月重置的权益
  const wasteAlertItems = useMemo(() => {
    if (!state.settings.wasteAlertEnabled) return [];
    if (daysUntilReset === null || daysUntilReset > WASTE_ALERT_DAYS_THRESHOLD) {
      return [];
    }
    const candidates: string[] = [];
    for (const id of ['google_one', 'ai_studio', 'flow', 'colab'] as const) {
      const meta = activePlan.benefits[id];
      if (!meta.monthlyReset) continue;
      const rec = state.benefits[id];
      // 若尚未同步，或检测到仍有剩余额度 > 0，则提示检查
      if (
        rec.metrics.remainingValue === undefined ||
        rec.metrics.remainingValue > 0
      ) {
        candidates.push(benefitCatalog[id].title.split(' ')[0]);
      }
    }
    return candidates;
  }, [activePlan, benefitCatalog, daysUntilReset, state.benefits, state.settings.wasteAlertEnabled]);

  const handleUpdateSettings = async (patch: Partial<UserSettings>) => {
    const next = await updateSettings(patch);
    setState(next);
  };

  const handleToggleTheme = () => {
    if (pendingTheme) return;
    const nextTheme = isDark ? 'light' : 'dark';
    setPendingTheme(nextTheme);
    void handleUpdateSettings({ theme: nextTheme })
      .catch(() => showToast(isEn ? 'Failed to save theme. Please retry.' : '主题保存失败，请重试'))
      .finally(() => setPendingTheme(null));
  };

  const handleSyncAll = async () => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'SYNC_ALL',
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
      if (!res?.ok) {
        if (res?.cooldownRemainingMs) {
          showToast(
            isEn
              ? `Cooling down — retry in ${formatCooldown(res.cooldownRemainingMs, locale)}`
              : `冷却中，请 ${formatCooldown(res.cooldownRemainingMs, locale)} 后再试`
          );
        } else if (res?.error) {
          showToast(res.error);
        }
      }
    } catch {
      showToast(isEn ? 'Cannot reach background sync service. Please retry.' : '无法连接后台同步服务，请重试');
    }
  };

  const handleSyncSingle = async (benefitId: SyncableBenefitId) => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'SYNC_SINGLE',
        benefitId,
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
      if (!res?.ok && res?.error) {
        showToast(res.error);
      }
    } catch {
      showToast(isEn ? 'Single refresh failed. Please retry.' : '触发单项刷新失败，请重试');
    }
  };

  const handleOpenSite = (benefitId: BenefitId) => {
    const url = buildAccountUrl(benefitId);
    void chrome.tabs.create({ url });
  };

  const handleToggleCollapse = (benefitId: BenefitId) => {
    const set = new Set(state.settings.collapsedCards);
    if (set.has(benefitId)) {
      set.delete(benefitId);
    } else {
      set.add(benefitId);
    }
    void handleUpdateSettings({ collapsedCards: Array.from(set) });
  };

  const handleMoveCard = (benefitId: BenefitId, delta: -1 | 1) => {
    const order = [...state.settings.cardOrder];
    const index = order.indexOf(benefitId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    void handleUpdateSettings({ cardOrder: order });
  };

  const handleSaveCalibration = async (metrics: BenefitMetrics) => {
    if (!calibratingId) return;
    const next = await saveManualCalibration(calibratingId, metrics);
    setState(next);
    setCalibratingId(null);
    showToast(isEn ? 'Manual calibration saved' : '已保存手动校准');
  };

  const handleClearCalibration = async () => {
    if (!calibratingId) return;
    const next = await saveManualCalibration(calibratingId, null);
    setState(next);
    setCalibratingId(null);
    showToast(isEn ? 'Restored auto/default display' : '已恢复自动/默认展示');
  };

  // 根据套餐过滤卡片（若某项在当前套餐未包含，如免费版 Flow，仍可通过折叠展示或仅展示适用项）
  const visibleCardOrder = state.settings.cardOrder.filter((id) => {
    if (id === 'ecosystem') return true;
    return activePlan.benefits[id].included || Boolean(state.benefits[id].manualOverride);
  });

  return (
    <LocaleContext.Provider value={locale}>
    <div className="flex min-h-[520px] max-h-[600px] w-[400px] flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Header
        plan={activePlan}
        planSource={planSource}
        daysUntilReset={daysUntilReset}
        resetDay={activeResetDay}
        syncProgress={state.syncProgress}
        theme={theme}
        isDark={isDark}
        view={view}
        availableUpdateVersion={
          updateInfo?.hasUpdate && !updateInfo.dismissed ? updateInfo.latestVersion : null
        }
        onOpenUpdateModal={() => setShowUpdateModal(true)}
        onToggleView={() => setView(view === 'dashboard' ? 'settings' : 'dashboard')}
        onToggleTheme={handleToggleTheme}
        onSyncAll={() => void handleSyncAll()}
      />

      {toast && (
        <div className="mx-4 mt-2.5 rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-md dark:bg-indigo-600">
          {toast}
        </div>
      )}

      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {view === 'settings' ? (
          <SettingsView
            state={state}
            updateInfo={updateInfo}
            onUpdateInfoChange={setUpdateInfo}
            onUpdateSettings={handleUpdateSettings}
            onStateReplaced={setState}
          />
        ) : (
          <div className="space-y-2.5 p-3.5">
            {/* 首次未同步引导卡片 */}
            {planSource === 'pending' && !state.syncProgress.running && (
              <div className="flex items-start justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/90 px-3 py-2.5 text-xs text-indigo-900 dark:border-indigo-900/80 dark:bg-indigo-950/50 dark:text-indigo-200">
                <div>
                  <p className="font-semibold">
                    {isEn ? 'Your Google AI account is not synced yet' : '尚未同步您的 Google AI 账号数据'}
                  </p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    {isEn
                      ? 'Showing default plan references below. Click "Sync All" above to silently read your real plan and quotas.'
                      : '下方当前仅展示默认参考项。点击右上角「一键同步」即可静默读取您的真实订阅套餐与各平台余量。'}
                  </p>
                </div>
              </div>
            )}

            {/* 月度防浪费提醒横幅 */}
            {wasteAlertItems.length > 0 && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/90 px-3 py-2.5 text-xs text-amber-900 dark:border-amber-900/80 dark:bg-amber-950/50 dark:text-amber-200">
                <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <p className="font-semibold">
                    {isEn
                      ? `Monthly Reset Reminder: ${daysUntilReset}d left`
                      : `月度防浪费提醒：距离额度重置还有 ${daysUntilReset} 天`}
                  </p>
                  <p className="mt-0.5 text-[11px] opacity-90">
                    {isEn
                      ? 'Check remaining AI Credits, Cloud credits, or Colab Compute Units before they expire.'
                      : '建议检查本月可消耗的 AI 点数、AI Studio 赠金或 Colab 计算单元，避免过期清零。'}
                  </p>
                </div>
              </div>
            )}

            {/* 同步错误提示 */}
            {state.syncProgress.lastError && !state.syncProgress.running && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
                {isEn ? 'Last sync notice: ' : '上次同步提示：'}
                {localizeMetricText(state.syncProgress.lastError, locale)}
              </div>
            )}

            {/* 权益卡片列表 */}
            <ProgressBarModeContext.Provider value={state.settings.progressBarMode}>
              <ShowUsagePaceContext.Provider value={state.settings.showUsagePace}>
                {visibleCardOrder.map((id, idx) => {
                const collapsed = state.settings.collapsedCards.includes(id);
                const canMoveUp = idx > 0;
                const canMoveDown = idx < visibleCardOrder.length - 1;

                if (id === 'ecosystem') {
                  return (
                    <EcosystemCard
                      key={id}
                      perks={activePlan.ecosystemPerks}
                      collapsed={collapsed}
                      canMoveUp={canMoveUp}
                      canMoveDown={canMoveDown}
                      onToggleCollapse={() => handleToggleCollapse(id)}
                      onMoveUp={() => handleMoveCard(id, -1)}
                      onMoveDown={() => handleMoveCard(id, 1)}
                      onOpenBenefits={() => handleOpenSite('ecosystem')}
                    />
                  );
                }

                const catalog = benefitCatalog[id];
                const CardComponent = PLATFORM_CARD_REGISTRY[id];
                return (
                  <CardComponent
                    key={id}
                    catalog={catalog}
                    plan={activePlan}
                    planMeta={activePlan.benefits[id]}
                    record={state.benefits[id]}
                    daysUntilReset={daysUntilReset}
                    collapsed={collapsed}
                    isSyncingThis={
                      state.syncProgress.running &&
                      state.syncProgress.currentTargetId === id
                    }
                    isGlobalSyncing={state.syncProgress.running}
                    canMoveUp={canMoveUp}
                    canMoveDown={canMoveDown}
                    onToggleCollapse={() => handleToggleCollapse(id)}
                    onMoveUp={() => handleMoveCard(id, -1)}
                    onMoveDown={() => handleMoveCard(id, 1)}
                    onOpenSite={() => handleOpenSite(id)}
                    onRefreshSingle={
                      catalog.syncable
                        ? () => void handleSyncSingle(id as SyncableBenefitId)
                        : undefined
                    }
                    onCalibrate={() => setCalibratingId(id)}
                  />
                );
              })}
              </ShowUsagePaceContext.Provider>
            </ProgressBarModeContext.Provider>

            <footer className="pb-1 pt-2 text-center text-[10px] text-slate-400 dark:text-slate-500">
              {state.planDetection.detectedAccountLabel
                ? isEn
                  ? `Signed in as: ${state.planDetection.detectedAccountLabel}`
                  : `当前账号：${state.planDetection.detectedAccountLabel}`
                : isEn
                  ? 'Reuses your Chrome Google session · 100% local'
                  : '复用 Chrome 当前本地 Google 登录态 · 纯本地运行'}
            </footer>
          </div>
        )}
      </main>

      {calibratingId && calibratingId !== 'ecosystem' && (
        <CalibrateModal
          catalog={benefitCatalog[calibratingId]}
          record={state.benefits[calibratingId]}
          onSave={(metrics) => void handleSaveCalibration(metrics)}
          onClearManual={() => void handleClearCalibration()}
          onClose={() => setCalibratingId(null)}
        />
      )}
      {showUpdateModal && updateInfo?.hasUpdate && (
        <UpdateModal
          updateInfo={updateInfo}
          onDismissVersion={() => {
            void dismissUpdateNotice(updateInfo.latestVersion);
            setUpdateInfo({ ...updateInfo, dismissed: true });
            setShowUpdateModal(false);
            showToast(
              isEn
                ? `Skipped v${updateInfo.latestVersion} — you can check again in Settings`
                : `已暂不提醒 v${updateInfo.latestVersion}，可在设置中随时检查更新`
            );
          }}
          onClose={() => setShowUpdateModal(false)}
        />
      )}
    </div>
    </LocaleContext.Provider>
  );
}
