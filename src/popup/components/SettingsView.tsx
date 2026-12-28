import { useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Bug,
  Check,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { localizeMetricText, useLocale } from '../../shared/i18n';
import { DEFAULT_CARD_ORDER, getPlanList } from '../../shared/plans';
import {
  clearAllCache,
  exportBackupJson,
  importBackupJson,
  updateDesktopBridgeState,
} from '../../shared/storage';
import {
  removeNativeMessagingPermission,
  requestNativeMessagingPermission,
} from '../../shared/desktopSnapshot';
import {
  buildAiUpdatePrompt,
  checkForUpdate,
  CHROME_WEB_STORE_EXTENSION_ID,
  CHROME_WEB_STORE_URL,
  getCurrentExtensionVersion,
  isChromeWebStoreBuild,
  RELEASES_PAGE_URL,
  type UpdateCheckResult,
} from '../../shared/updateCheck';
import type {
  DesktopBridgeStatus,
  HubStorageState,
  LanguageMode,
  PlanId,
  ProgressBarMode,
  RuntimeMessage,
  RuntimeResponse,
  ThemeMode,
  UserSettings,
} from '../../shared/types';

interface SettingsViewProps {
  state: HubStorageState;
  updateInfo: UpdateCheckResult | null;
  onUpdateInfoChange: (next: UpdateCheckResult | null) => void;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  onStateReplaced: (next: HubStorageState) => void;
}

export function SettingsView({
  state,
  updateInfo,
  onUpdateInfoChange,
  onUpdateSettings,
  onStateReplaced,
}: SettingsViewProps) {
  const locale = useLocale();
  const isEn = locale === 'en';
  const planList = getPlanList(locale);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [doneAction, setDoneAction] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [bridgeBusy, setBridgeBusy] = useState(false);
  const [pingingBridge, setPingingBridge] = useState(false);
  const currentVersion = getCurrentExtensionVersion();
  const isStoreBuild = isChromeWebStoreBuild();

  const flashDone = (key: string) => {
    setDoneAction(key);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setDoneAction((curr) => (curr === key ? null : curr));
    }, 2000);
  };
  const extensionId = (() => {
    try {
      return chrome.runtime.id || '';
    } catch {
      return '';
    }
  })();
  const isOfficialStoreExt = extensionId === CHROME_WEB_STORE_EXTENSION_ID;
  const macBindingUrl = navigator.platform.startsWith('Mac') && /^[a-p]{32}$/.test(extensionId)
    ? `google-ai-hub://bind?extensionId=${extensionId}`
    : null;

  const bridgeStatusMeta: Record<
    DesktopBridgeStatus,
    { label: string; tone: string }
  > = {
    disabled: {
      label: isEn ? 'Off' : '未开启',
      tone: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
    },
    permission_denied: {
      label: isEn ? 'Denied' : '未授权',
      tone: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    },
    host_missing: {
      label: isEn ? 'Bridge Missing' : '未检测到本地桥接',
      tone: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
    },
    connected: {
      label: isEn ? 'Connected' : '已连接',
      tone: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
    },
    conflict_other_profile: {
      label: isEn ? 'Other Profile' : '其他配置占用',
      tone: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    },
    error: {
      label: isEn ? 'Bridge Error' : '桥接异常',
      tone: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
    },
  };

  const handleToggleDesktopShare = async (enabled: boolean) => {
    setBridgeBusy(true);
    try {
      if (enabled) {
        const granted = await requestNativeMessagingPermission();
        if (!granted) {
          await onUpdateSettings({ desktopShareEnabled: false });
          const next = await updateDesktopBridgeState({
            status: 'permission_denied',
            lastError: isEn ? 'nativeMessaging permission denied' : '用户拒绝了 nativeMessaging 权限',
          });
          onStateReplaced(next);
          showNotice(
            'err',
            isEn
              ? 'Local bridge permission denied; extension features are unaffected'
              : '未授予本地桥接权限，原扩展功能不受影响'
          );
          return;
        }
        await onUpdateSettings({ desktopShareEnabled: true });
        const res = (await chrome.runtime.sendMessage({
          type: 'DESKTOP_BRIDGE_PUSH',
        } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
        if (res?.ok) {
          showNotice(
            'ok',
            isEn ? 'Desktop sharing enabled & snapshot published' : '已开启桌面共享并发布本地快照'
          );
        } else if (res?.error) {
          showNotice('err', res.error);
        }
      } else {
        await chrome.runtime
          .sendMessage({ type: 'DESKTOP_BRIDGE_CLEAR' } satisfies RuntimeMessage)
          .catch(() => {});
        await removeNativeMessagingPermission();
        await onUpdateSettings({ desktopShareEnabled: false });
        const next = await updateDesktopBridgeState({
          status: 'disabled',
          lastError: undefined,
        });
        onStateReplaced(next);
        showNotice('ok', isEn ? 'Desktop sharing disabled' : '已关闭桌面共享');
      }
    } finally {
      setBridgeBusy(false);
    }
  };

  const handlePingBridge = async () => {
    setBridgeBusy(true);
    setPingingBridge(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'DESKTOP_BRIDGE_PING',
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
      if (res?.ok) {
        flashDone('ping_bridge');
        showNotice('ok', isEn ? 'Local bridge connected' : '本地桥接连接正常');
      } else {
        showNotice('err', res?.error || (isEn ? 'Failed to ping local bridge' : '检测本地桥接失败'));
      }
    } catch {
      showNotice('err', isEn ? 'Failed to ping local bridge' : '检测本地桥接失败');
    } finally {
      setBridgeBusy(false);
      setPingingBridge(false);
    }
  };

  const handlePublishBridge = async (forceTakeover = false) => {
    setBridgeBusy(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'DESKTOP_BRIDGE_PUSH',
        forceTakeover,
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
      if (res?.ok) {
        showNotice(
          'ok',
          forceTakeover
            ? isEn
              ? 'Took over as active publisher & updated snapshot'
              : '已接管为当前唯一发布配置并更新快照'
            : isEn
              ? 'Local snapshot updated'
              : '已更新本地快照'
        );
      } else {
        showNotice('err', res?.error || (isEn ? 'Failed to publish snapshot' : '发布快照失败'));
      }
    } catch {
      showNotice('err', isEn ? 'Failed to publish snapshot' : '发布快照失败');
    } finally {
      setBridgeBusy(false);
    }
  };

  const handleCheckStoreUpdate = async () => {
    const showStoreCheckFailed = () =>
      showNotice(
        'err',
        isEn
          ? 'Update check failed. Open the Store Page to check manually.'
          : '检查更新失败，可点击「商店详情」手动查看'
      );

    setCheckingUpdate(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'CHECK_STORE_UPDATE',
      } satisfies RuntimeMessage)) as RuntimeResponse | undefined;
      const storeUpdate = res?.storeUpdate;
      if (!res?.ok || !storeUpdate) {
        showStoreCheckFailed();
        return;
      }

      if (storeUpdate.status === 'update_available') {
        const ver = storeUpdate.version ? ` v${storeUpdate.version}` : '';
        showNotice(
          'ok',
          isEn
            ? `Update${ver} available — downloading and applying automatically…`
            : `发现新版本${ver}，Chrome 正在自动下载并应用更新…`
        );
      } else if (storeUpdate.status === 'no_update') {
        showNotice(
          'ok',
          isEn ? `Up to date (v${currentVersion})` : `当前已是最新版本 v${currentVersion}`
        );
      } else if (storeUpdate.status === 'throttled') {
        showNotice(
          'err',
          isEn
            ? 'Update check throttled by Chrome Web Store. Please try again later.'
            : '检查过于频繁，Chrome 应用商店已限流，请稍后再试'
        );
      } else if (storeUpdate.status === 'offline') {
        showNotice(
          'err',
          isEn
            ? 'You are offline. Check your network and try again.'
            : '当前处于离线状态，请检查网络后重试'
        );
      } else {
        showStoreCheckFailed();
      }
    } catch {
      showStoreCheckFailed();
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await checkForUpdate(true);
      onUpdateInfoChange(res);
      if (res?.hasUpdate) {
        showNotice(
          'ok',
          isEn
            ? `New version v${res.latestVersion} available — download below to update`
            : `发现新版本 v${res.latestVersion}，可点击下方按钮下载覆盖更新`
        );
      } else {
        showNotice(
          'ok',
          isEn ? `Up to date (v${currentVersion})` : `当前已是最新版本 v${currentVersion}`
        );
      }
    } catch {
      showNotice(
        'err',
        isEn
          ? 'Update check failed: cannot reach GitHub Releases'
          : '检查更新失败：无法连接 GitHub Releases，请检查网络后重试'
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const showNotice = (type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 3200);
  };

  const handleExport = async () => {
    try {
      const json = await exportBackupJson();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `google-ai-hub-backup-${today}.json`;
      a.click();
      URL.revokeObjectURL(url);
      flashDone('export_json');
      showNotice(
        'ok',
        isEn
          ? 'Exported local JSON backup (excludes credentials & account labels; keeps manual notes)'
          : '已导出本地 JSON 备份（不含凭据与账号信息；含你手动填写的个人备注）'
      );
    } catch {
      showNotice('err', isEn ? 'Failed to export backup' : '导出备份失败');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const next = await importBackupJson(text);
      onStateReplaced(next);
      showNotice('ok', isEn ? 'Backup imported and restored' : '备份已导入并恢复');
    } catch {
      showNotice(
        'err',
        isEn
          ? 'Import failed: please select a valid Google AI Hub JSON backup'
          : '导入失败：请确认选择的是合法的 Google AI Hub JSON 备份文件'
      );
    } finally {
      e.target.value = '';
    }
  };

  const handleClearCache = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      window.setTimeout(() => setConfirmClear(false), 5000);
      return;
    }
    await chrome.runtime
      .sendMessage({ type: 'DESKTOP_BRIDGE_CLEAR' } satisfies RuntimeMessage)
      .catch(() => {});
    const fresh = await clearAllCache();
    onStateReplaced(fresh);
    setConfirmClear(false);
    showNotice(
      'ok',
      isEn
        ? 'Cleared all local cache & desktop snapshots, and reset settings'
        : '已清空全部本地缓存与桌面快照，并重置设置'
    );
  };

  const handleCopyDiagnostics = async () => {
    try {
      const report = Object.values(state.benefits)
        .filter((b) => b.debugInfo)
        .map((b) => ({
          id: b.id,
          status: b.status,
          host: b.debugInfo?.host,
          reason: b.debugInfo?.reason,
        }));
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      flashDone('copy_diag');
      showNotice(
        'ok',
        isEn
          ? 'Copied sanitized diagnostics (hosts & status codes only, no personal data)'
          : '已复制安全诊断状态（仅含站点域名与状态码，不含页面文本或个人信息）'
      );
    } catch {
      showNotice('err', isEn ? 'Failed to copy diagnostics' : '复制诊断信息失败');
    }
  };

  return (
    <div className="space-y-3 p-4 pb-12">
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-3 left-3 right-3 z-50 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium shadow-lg backdrop-blur-md transition-all ${
            notice.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/95 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/95 dark:text-emerald-200'
              : 'border-rose-200 bg-rose-50/95 text-rose-800 dark:border-rose-800 dark:bg-rose-950/95 dark:text-rose-200'
          }`}
        >
          <span className="min-w-0 flex-1 break-all">{notice.text}</span>
        </div>
      )}

      {/* 当前已识别账号（只读展示） */}
      {state.planDetection.detectedAccountLabel && (
        <section className="rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {isEn ? 'Signed-in Google Account' : '当前已登录 Google 账号'}
          </h2>
          <p className="mt-1 text-xs font-medium text-indigo-600 dark:text-indigo-400">
            {state.planDetection.detectedAccountLabel}
          </p>
        </section>
      )}

      {/* 低频定时自动同步 */}
      <section className="rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {isEn ? 'Scheduled Background Sync' : '定时后台自动同步'}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {isEn
                ? 'Low-frequency cache refresh (min 1h) for instant popup load'
                : '低频自动刷新缓存（最低 1 小时，打开面板即可秒看数据）'}
            </p>
          </div>
          <select
            value={state.settings.autoSyncIntervalMinutes}
            onChange={(e) =>
              void onUpdateSettings({ autoSyncIntervalMinutes: Number(e.target.value) })
            }
            className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value={0}>{isEn ? 'Off (manual only)' : '关闭（仅手动）'}</option>
            <option value={60}>{isEn ? 'Every 1h (rec.)' : '每 1 小时（推荐）'}</option>
            <option value={120}>{isEn ? 'Every 2h' : '每 2 小时'}</option>
            <option value={240}>{isEn ? 'Every 4h' : '每 4 小时'}</option>
            <option value={360}>{isEn ? 'Every 6h' : '每 6 小时'}</option>
            <option value={720}>{isEn ? 'Every 12h' : '每 12 小时'}</option>
          </select>
        </div>
      </section>

      {/* 套餐与重置日兜底 */}
      <section className="space-y-3 rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {isEn ? 'Subscription Plan Override' : '订阅套餐手动兜底'}
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {isEn ? (
              <>
                Auto-detected from Google One (detected:{' '}
                {localizeMetricText(state.planDetection.detectedPlanRawName, locale) || 'none'}). Override manually if needed:
              </>
            ) : (
              <>
                默认从 Google One 自动识别（当前识别结果：
                {state.planDetection.detectedPlanRawName || '尚未识别'}）。若识别不准可手动指定：
              </>
            )}
          </p>
          <select
            value={state.settings.manualPlanOverride ?? 'auto'}
            onChange={(e) => {
              const val = e.target.value;
              void onUpdateSettings({
                manualPlanOverride: val === 'auto' ? null : (val as PlanId),
              });
            }}
            className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="auto">{isEn ? 'Auto-detect (Recommended)' : '跟随自动识别（推荐）'}</option>
            {planList.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.monthlyPriceHint}
              </option>
            ))}
          </select>
        </div>

        <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {isEn ? 'Monthly Reset Day (Override)' : '每月额度重置日（兜底）'}
            </label>
            <select
              value={state.settings.manualResetDay ?? 'auto'}
              onChange={(e) => {
                const val = e.target.value;
                void onUpdateSettings({
                  manualResetDay: val === 'auto' ? null : Number(val),
                });
              }}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="auto">{isEn ? 'Auto' : '自动识别'}</option>
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {isEn ? `Day ${d}` : `每月 ${d} 日`}
                </option>
              ))}
            </select>
          </div>

          <label className="mt-2.5 flex cursor-pointer items-center justify-between text-xs text-slate-700 dark:text-slate-300">
            <span>
              {isEn
                ? 'Monthly anti-waste alert (≤ 5d before reset)'
                : '开启月度防浪费提醒（距重置 ≤ 5 天）'}
            </span>
            <input
              type="checkbox"
              checked={state.settings.wasteAlertEnabled}
              onChange={(e) =>
                void onUpdateSettings({ wasteAlertEnabled: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
          </label>
        </div>
      </section>

      {/* 外观与语言设置 */}
      <section className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {isEn ? 'Language' : '界面语言'}
          </span>
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            {(
              [
                ['system', isEn ? 'Auto' : '跟随系统'],
                ['zh', '中文'],
                ['en', 'EN'],
              ] as [LanguageMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => void onUpdateSettings({ language: mode })}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  state.settings.language === mode
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-700 dark:text-indigo-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {isEn ? 'Theme' : '外观主题'}
          </span>
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            {(
              [
                ['system', isEn ? 'System' : '跟随系统'],
                ['light', isEn ? 'Light' : '浅色'],
                ['dark', isEn ? 'Dark' : '深色'],
              ] as [ThemeMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => void onUpdateSettings({ theme: mode })}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  state.settings.theme === mode
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-700 dark:text-indigo-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            {isEn ? 'Progress Bar' : '进度条展示'}
          </span>
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            {(
              [
                ['remaining', isEn ? 'Remaining' : '按剩余量'],
                ['used', isEn ? 'Used' : '按使用量'],
              ] as [ProgressBarMode, string][]
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => void onUpdateSettings({ progressBarMode: mode })}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  state.settings.progressBarMode === mode
                    ? 'bg-white text-indigo-600 shadow-xs dark:bg-slate-700 dark:text-indigo-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <div>
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {isEn ? 'Usage Pace Marker' : '显示用量节奏'}
            </span>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {isEn
                ? 'Compare usage against linear time pace to highlight reserve or ahead'
                : '按重置周期对比线性消耗进度，标记预留与透支比例'}
            </p>
          </div>
          <input
            type="checkbox"
            checked={state.settings.showUsagePace}
            onChange={(e) =>
              void onUpdateSettings({ showUsagePace: e.target.checked })
            }
            className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <span className="text-xs text-slate-600 dark:text-slate-400">
            {isEn ? 'Card order & collapse' : '卡片顺序与折叠状态'}
          </span>
          <button
            type="button"
            onClick={() => {
              void onUpdateSettings({
                cardOrder: [...DEFAULT_CARD_ORDER],
                collapsedCards: ['ecosystem'],
              });
              flashDone('reset_order');
              showNotice('ok', isEn ? 'Default card order restored' : '已恢复默认卡片顺序');
            }}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition active:scale-[0.97] ${
              doneAction === 'reset_order'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            {doneAction === 'reset_order' ? (
              <>
                <Check className="h-3 w-3" />
                {isEn ? 'Restored' : '已恢复默认'}
              </>
            ) : (
              <>
                <RotateCcw className="h-3 w-3" />
                {isEn ? 'Reset' : '恢复默认'}
              </>
            )}
          </button>
        </div>
      </section>

      {/* 桌面共享（可选 nativeMessaging 桥接） */}
      <section className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                {isEn ? 'Desktop Sharing (Menu Bar / AGY)' : '桌面共享（菜单栏 / AGY）'}
              </h2>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${bridgeStatusMeta[state.desktopBridge.status].tone}`}
              >
                {bridgeStatusMeta[state.desktopBridge.status].label}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {isEn
                ? 'Off by default. Writes a sanitized local snapshot for the macOS menu bar app and AGY pane (no account, notes, or URLs).'
                : '默认关闭。开启后将白名单脱敏快照写入本机私有目录，供 macOS 菜单栏与 AGY 侧边栏只读展示（不含账号/备注/URL）。'}
            </p>
          </div>
          <input
            type="checkbox"
            disabled={bridgeBusy}
            checked={state.settings.desktopShareEnabled}
            onChange={(e) => void handleToggleDesktopShare(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-wait"
          />
        </div>

        {macBindingUrl && !state.settings.desktopShareEnabled && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {isOfficialStoreExt
              ? isEn
                ? 'Official Chrome Web Store build: the macOS menu bar app binds automatically on launch (or click "Connect Chrome" in AGY), then enable sharing.'
                : '当前为 Chrome 应用商店正式版：macOS 菜单栏 App 启动后会自动绑定（AGY 看板可点「连接 Chrome」一键绑定），直接开启共享即可。'
              : isEn
                ? 'First time: click "Bind to Mac" and confirm in the menu bar app, or click "Connect Chrome" in AGY, then enable sharing.'
                : '首次使用时，点「绑定到 Mac」在菜单栏 App 确认，或在 AGY 看板点「连接 Chrome」。完成绑定后开启共享。'}
          </p>
        )}

        {state.desktopBridge.lastError && state.settings.desktopShareEnabled && (
          <p className="rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            {localizeMetricText(state.desktopBridge.lastError, locale)}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {macBindingUrl && (
            <a
              href={macBindingUrl}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-700 transition hover:bg-indigo-100 dark:border-indigo-900/60 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
            >
              <ExternalLink className="h-3 w-3" />
              {isEn ? 'Bind to Mac' : '绑定到 Mac'}
            </a>
          )}
          {extensionId && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(extensionId)
                  .then(() => {
                    flashDone('copy_ext_id');
                    showNotice(
                      'ok',
                      isEn ? `Copied Extension ID: ${extensionId}` : `已复制扩展 ID：${extensionId}`
                    );
                  })
                  .catch(() =>
                    showNotice('err', isEn ? 'Failed to copy Extension ID' : '复制扩展 ID 失败')
                  );
              }}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.97] ${
                doneAction === 'copy_ext_id'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              {doneAction === 'copy_ext_id' ? (
                <>
                  <Check className="h-3 w-3" />
                  {isEn ? 'Copied ID' : '已复制 ID'}
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  {isEn ? 'Copy Extension ID' : '复制扩展 ID'}
                </>
              )}
            </button>
          )}

          {state.settings.desktopShareEnabled && (
            <button
              type="button"
              disabled={bridgeBusy}
              onClick={() => void handlePingBridge()}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition active:scale-[0.97] disabled:cursor-wait disabled:opacity-60 ${
                doneAction === 'ping_bridge'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              {doneAction === 'ping_bridge' ? (
                <>
                  <Check className="h-3 w-3" />
                  {isEn ? 'Connected' : '连接正常'}
                </>
              ) : (
                <>
                  <RefreshCw className={`h-3 w-3 ${pingingBridge ? 'animate-spin' : ''}`} />
                  {pingingBridge ? (isEn ? 'Checking…' : '检测中…') : isEn ? 'Test Bridge' : '检测连接'}
                </>
              )}
            </button>
          )}

          {state.settings.desktopShareEnabled &&
            state.desktopBridge.status === 'conflict_other_profile' && (
              <button
                type="button"
                disabled={bridgeBusy}
                onClick={() => void handlePublishBridge(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-rose-700 active:scale-[0.97] disabled:cursor-wait disabled:opacity-60"
              >
                {isEn ? 'Take Over as Publisher' : '设为当前唯一发布配置'}
              </button>
            )}
          {state.settings.desktopShareEnabled && state.desktopBridge.status !== 'conflict_other_profile' && (
            <button
              type="button"
              disabled={bridgeBusy}
              onClick={() => void handlePublishBridge()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Upload className="h-3 w-3" />
              {isEn ? 'Publish Snapshot' : '发布快照'}
            </button>
          )}
        </div>
      </section>

      {/* 数据备份与清理 */}
      <section className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          {isEn ? 'Local Backup & Cleanup' : '本地数据备份与清理'}
        </h2>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleExport()}
            className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
              doneAction === 'export_json'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }`}
          >
            {doneAction === 'export_json' ? (
              <>
                <Check className="h-3.5 w-3.5" />
                {isEn ? 'Exported' : '已导出'}
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                {isEn ? 'Export JSON' : '导出 JSON'}
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <Upload className="h-3.5 w-3.5" />
            {isEn ? 'Import JSON' : '导入 JSON'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleImportFile(e)}
            className="hidden"
          />
        </div>

        <button
          type="button"
          onClick={() => void handleCopyDiagnostics()}
          className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition active:scale-[0.98] ${
            doneAction === 'copy_diag'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
          }`}
        >
          {doneAction === 'copy_diag' ? (
            <>
              <Check className="h-3.5 w-3.5" />
              {isEn ? 'Copied Sanitized Diagnostics' : '已复制脱敏诊断摘要'}
            </>
          ) : (
            <>
              <Bug className="h-3.5 w-3.5" />
              {isEn
                ? 'Copy Sanitized Sync Diagnostics'
                : '复制脱敏同步诊断摘要（排查未抓到数值）'}
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => void handleClearCache()}
          className={`flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition ${
            confirmClear
              ? 'bg-rose-600 text-white hover:bg-rose-700'
              : 'border border-rose-200 bg-rose-50/60 text-rose-700 hover:bg-rose-100/70 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {confirmClear
            ? isEn
              ? 'Click again to confirm: clear all local cache'
              : '再次点击确认：清空全部本地缓存'
            : isEn
              ? 'Clear All Local Cache'
              : '一键清空全部本地缓存'}
        </button>
      </section>

      {/* 版本与检查更新 */}
      <section className="space-y-2.5 rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              {isEn ? 'Version & Updates' : '版本与更新'}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {isEn ? `Current v${currentVersion}` : `当前版本 v${currentVersion}`}
              {isStoreBuild ? (
                <span className="ml-1.5 text-slate-400 dark:text-slate-500">
                  {isEn ? '· Auto-checked every 12h' : '· 每 12 小时自动检查'}
                </span>
              ) : updateInfo?.hasUpdate ? (
                <span className="ml-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                  {isEn ? `· v${updateInfo.latestVersion} available` : `· 有新版 v${updateInfo.latestVersion}`}
                </span>
              ) : updateInfo ? (
                <span className="ml-1.5 text-slate-400 dark:text-slate-500">
                  {isEn ? '· Up to date' : '· 已是最新'}
                </span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            disabled={checkingUpdate}
            onClick={() => void (isStoreBuild ? handleCheckStoreUpdate() : handleCheckUpdate())}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 disabled:cursor-wait disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <RefreshCw className={`h-3 w-3 ${checkingUpdate ? 'animate-spin' : ''}`} />
            {checkingUpdate ? (isEn ? 'Checking…' : '检查中…') : isEn ? 'Check Updates' : '检查更新'}
          </button>
        </div>

        {isStoreBuild && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <span>
              {isEn
                ? 'Delivered & auto-applied via Chrome Web Store'
                : '通过 Chrome 应用商店自动下载并应用更新'}
            </span>
            <button
              type="button"
              onClick={() => void chrome.tabs.create({ url: CHROME_WEB_STORE_URL })}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-indigo-600 transition hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              {isEn ? 'Store Page' : '商店详情'}
              <ExternalLink className="h-3 w-3" />
            </button>
          </div>
        )}

        {!isStoreBuild && updateInfo?.hasUpdate && (
          <div className="space-y-2 rounded-lg bg-emerald-50/80 px-2.5 py-2 text-[11px] text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
            <p className="flex items-center gap-1 font-medium">
              <ArrowUpCircle className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              {isEn
                ? `v${updateInfo.latestVersion} released — extract over existing folder and reload`
                : `v${updateInfo.latestVersion} 已发布，解压覆盖原目录后刷新扩展即可`}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void chrome.tabs.create({ url: updateInfo.downloadUrl })}
                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
              >
                <Download className="h-3 w-3" />
                {isEn ? 'Download ZIP' : '下载 ZIP'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(buildAiUpdatePrompt(updateInfo.downloadUrl, locale))
                    .then(() => {
                      flashDone('copy_ai_update');
                      showNotice(
                        'ok',
                        isEn
                          ? 'Copied AI update prompt — paste to your AI assistant to update'
                          : '已复制 AI 更新指令，直接发给 AI 助手即可自动覆盖更新'
                      );
                    })
                    .catch(() =>
                      showNotice(
                        'err',
                        isEn ? 'Failed to copy AI update prompt' : '复制 AI 更新指令失败'
                      )
                    );
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-emerald-300/80 bg-white/80 px-2 py-1 text-[11px] font-medium text-emerald-800 transition hover:bg-white active:scale-[0.97] dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
              >
                {doneAction === 'copy_ai_update' ? (
                  <>
                    <Check className="h-3 w-3" />
                    {isEn ? 'Copied' : '已复制指令'}
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    {isEn ? 'Copy AI Update Prompt' : '复制 AI 更新指令'}
                  </>
                )}
              </button>
              <button
                type="button"
                title={isEn ? 'View release notes' : '查看更新说明'}
                onClick={() =>
                  void chrome.tabs.create({ url: updateInfo.releaseUrl || RELEASES_PAGE_URL })
                }
                className="inline-flex items-center gap-0.5 rounded-md border border-emerald-300/80 bg-white/70 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-white dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
              >
                {isEn ? 'Release Notes' : '更新说明'}
                <ExternalLink className="h-3 w-3" />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 隐私声明 */}
      <div className="flex items-start gap-2 rounded-xl bg-emerald-50/70 p-3 text-[11px] leading-relaxed text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          {isEn ? (
            <>
              Quota Hub for Google AI runs 100% locally in your browser. It never reads passwords or
              cookies and never uploads account or usage data
              {!isChromeWebStoreBuild()
                ? ' (update checks only fetch version metadata from GitHub Releases)'
                : ''}
              . Everything is stored locally in
              <code className="mx-0.5 rounded bg-emerald-100 px-1 py-0.5 dark:bg-emerald-900/60">
                chrome.storage.local
              </code>
              .
            </>
          ) : (
            <>
              Quota Hub for Google AI 完全在您的浏览器本地运行，不读取密码或 Cookie，绝不上传任何账号或用量数据
              {!isChromeWebStoreBuild()
                ? '（仅检查更新时只读访问 GitHub Releases 版本号）'
                : ''}
              ，所有数据仅保存在
              <code className="mx-0.5 rounded bg-emerald-100 px-1 py-0.5 dark:bg-emerald-900/60">
                chrome.storage.local
              </code>
              中。
            </>
          )}
        </p>
      </div>
    </div>
  );
}
