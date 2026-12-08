import { Sparkles } from 'lucide-react';
import { localizeMetricText, useLocale } from '../../../shared/i18n';
import { computeUsagePace } from '../../../shared/pace';
import { CardShell } from './CardShell';
import { UsageBar } from './UsageBar';
import type { PlatformCardProps } from './types';

export function GeminiCard(props: PlatformCardProps) {
  const { planMeta, record } = props;
  const locale = useLocale();
  const isEn = locale === 'en';
  const primaryText = localizeMetricText(record.metrics.primaryText, locale) || planMeta.defaultSummary;
  const secondaryText = localizeMetricText(record.metrics.secondaryText, locale) || planMeta.defaultSecondary;
  const resetInfo = localizeMetricText(record.metrics.resetInfo, locale);

  return (
    <CardShell
      {...props}
      icon={<Sparkles className="h-4 w-4 text-sky-600 dark:text-sky-400" />}
      collapsedSummary={primaryText}
    >
      <div>
        <p className="text-[13px] font-medium text-slate-800 dark:text-slate-100">
          {primaryText}
        </p>
        {secondaryText && (
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {secondaryText}
          </p>
        )}
      </div>

      {typeof record.metrics.percent === 'number' && (
        <UsageBar
          label={
            record.source === 'manual'
              ? isEn
                ? 'Manual Usage'
                : '手动记录用量占比'
              : isEn
                ? '5h Window Used'
                : '当前 5 小时窗口已用'
          }
          percent={record.metrics.percent}
          pace={
            record.source === 'manual'
              ? null
              : computeUsagePace(
                  record.metrics.percent,
                  record.metrics.resetInfo,
                  '5h',
                  record.updatedAt
                )
          }
        />
      )}

      {typeof record.metrics.secondaryPercent === 'number' && (
        <UsageBar
          label={isEn ? 'Weekly Limit Used' : '每周限额已用'}
          percent={record.metrics.secondaryPercent}
          pace={computeUsagePace(
            record.metrics.secondaryPercent,
            record.metrics.resetInfo,
            'weekly',
            record.updatedAt
          )}
        />
      )}

      {resetInfo && (
        <p className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
          {resetInfo}
        </p>
      )}
    </CardShell>
  );
}
