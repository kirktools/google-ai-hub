import { useState } from 'react';
import { ArrowUpCircle, Check, Copy, Download, ExternalLink, X } from 'lucide-react';
import { useLocale } from '../../shared/i18n';
import { buildAiUpdatePrompt, type UpdateCheckResult } from '../../shared/updateCheck';

interface UpdateModalProps {
  updateInfo: UpdateCheckResult;
  onDismissVersion: () => void;
  onClose: () => void;
}

export function UpdateModal({
  updateInfo,
  onDismissVersion,
  onClose,
}: UpdateModalProps) {
  const locale = useLocale();
  const isEn = locale === 'en';
  const [copied, setCopied] = useState(false);

  const handleCopyAiPrompt = () => {
    void navigator.clipboard
      .writeText(buildAiUpdatePrompt(updateInfo.downloadUrl, locale))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => {});
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[340px] rounded-2xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <ArrowUpCircle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isEn
                  ? `New version v${updateInfo.latestVersion} available`
                  : `发现新版本 v${updateInfo.latestVersion}`}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isEn
                  ? `Current v${updateInfo.currentVersion}`
                  : `当前版本 v${updateInfo.currentVersion}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          {isEn ? (
            <>
              You can keep using the current version. To update, extract the new ZIP over your
              existing extension folder and click Reload in
              <code className="mx-1 rounded bg-slate-100 px-1 py-0.5 text-[11px] dark:bg-slate-800">
                chrome://extensions/
              </code>
              — all local data is preserved.
            </>
          ) : (
            <>
              不更新也可继续正常使用当前版本。如需更新，将新版解压覆盖原扩展目录并在
              <code className="mx-1 rounded bg-slate-100 px-1 py-0.5 text-[11px] dark:bg-slate-800">
                chrome://extensions/
              </code>
              点刷新即可，本地数据全部保留。
            </>
          )}
        </p>

        <div className="mt-3.5 space-y-2">
          <button
            type="button"
            onClick={handleCopyAiPrompt}
            className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition active:scale-[0.98] ${
              copied
                ? 'bg-emerald-600 text-white'
                : 'bg-indigo-600 text-white hover:bg-indigo-700'
            }`}
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                {isEn ? 'Copied! Send to your AI assistant' : '已复制 AI 更新指令，直接发给 AI 助手即可'}
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                {isEn ? 'Copy AI Auto-Update Prompt (Recommended)' : '复制 AI 自动更新指令（推荐）'}
              </>
            )}
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void chrome.tabs.create({ url: updateInfo.downloadUrl })}
              className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              {isEn ? 'Download ZIP' : '下载新版 ZIP'}
            </button>
            <button
              type="button"
              onClick={() => void chrome.tabs.create({ url: updateInfo.releaseUrl })}
              className="inline-flex cursor-pointer items-center justify-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 active:scale-[0.98] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {isEn ? 'Release Notes' : '更新说明'}
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <button
            type="button"
            onClick={onDismissVersion}
            className="cursor-pointer text-[11px] text-slate-400 transition hover:text-slate-600 dark:hover:text-slate-300"
          >
            {isEn ? 'Skip this version' : '暂不提醒此版本'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer text-[11px] font-medium text-slate-600 transition hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
          >
            {isEn ? 'Later' : '稍后再说'}
          </button>
        </div>
      </div>
    </div>
  );
}
