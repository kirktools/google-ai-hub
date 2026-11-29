import { BookOpen } from 'lucide-react';
import { computeUsagePace } from '../../../shared/pace';
import { CardShell } from './CardShell';
import { UsageBar } from './UsageBar';
import type { PlatformCardProps } from './types';

export function NotebookLmCard(props: PlatformCardProps) {
  const { planMeta, record } = props;
  const primaryText = record.metrics.primaryText || planMeta.defaultSummary;
  const secondaryText = record.metrics.secondaryText || planMeta.defaultSecondary;

  return (
    <CardShell
      {...props}
      icon={<BookOpen className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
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
          label={record.source === 'manual' ? '手动记录占比' : '当前 AI 用量已用（每日重置）'}
          percent={record.metrics.percent}
          pace={
            record.source === 'manual'
              ? null
              : computeUsagePace(
                  record.metrics.percent,
                  record.metrics.resetInfo,
                  'daily',
                  record.updatedAt
                )
          }
        />
      )}

      {typeof record.metrics.secondaryPercent === 'number' && (
        <UsageBar
          label="每周限额已用"
          percent={record.metrics.secondaryPercent}
          pace={computeUsagePace(
            record.metrics.secondaryPercent,
            record.metrics.resetInfo,
            'weekly',
            record.updatedAt
          )}
        />
      )}

      {record.metrics.resetInfo && (
        <p className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
          {record.metrics.resetInfo}
        </p>
      )}
    </CardShell>
  );
}
