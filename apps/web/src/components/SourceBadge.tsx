import type { SourceType } from '@quicksync/shared';
import { getSourceLabel } from '../lib/theme';

interface SourceBadgeProps {
  sourceType: SourceType;
  compact?: boolean;
  className?: string;
}

export function SourceBadge({
  sourceType,
  compact = false,
  className = '',
}: SourceBadgeProps) {
  const info = getSourceLabel(sourceType);
  return (
    <span
      title={info.description}
      className={`inline-flex items-center gap-1 rounded-full border font-semibold tracking-tight whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[10px] leading-none' : 'px-2 py-0.5 text-[11px] leading-tight'
      } ${info.bgClass} ${info.textClass} ${info.borderClass} ${className}`}
    >
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${info.dotClass}`}
      />
      {compact ? info.shortLabel : info.label}
    </span>
  );
}
