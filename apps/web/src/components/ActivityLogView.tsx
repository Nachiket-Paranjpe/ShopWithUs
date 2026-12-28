import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  RefreshCw,
  ShieldX,
} from 'lucide-react';
import type { AuditLogEntry } from '@quicksync/shared';
import { formatClockTime, formatRelativeTime, getStoreTheme } from '../lib/theme';

interface ActivityLogViewProps {
  logs: AuditLogEntry[];
  isLoading: boolean;
  onRefresh: () => void;
}

type ProviderFilter = 'all' | 'zepto' | 'system';
type DecisionFilter = 'all' | 'allowed' | 'prompted' | 'denied' | 'info';

function getDecisionStyle(decision: AuditLogEntry['policyDecision']) {
  switch (decision) {
    case 'allowed':
      return {
        label: 'Allowed',
        badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        icon: <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />,
      };
    case 'prompted':
      return {
        label: 'Prompted',
        badge: 'bg-amber-50 text-amber-900 border-amber-200',
        icon: <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />,
      };
    case 'denied':
      return {
        label: 'Denied',
        badge: 'bg-rose-50 text-rose-800 border-rose-200',
        icon: <ShieldX className="h-4 w-4 text-rose-600" aria-hidden="true" />,
      };
    case 'info':
    default:
      return {
        label: 'Info',
        badge: 'bg-sky-50 text-sky-800 border-sky-200',
        icon: <Info className="h-4 w-4 text-sky-600" aria-hidden="true" />,
      };
  }
}

export function ActivityLogView({ logs, isLoading, onRefresh }: ActivityLogViewProps) {
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('all');
  const [decisionFilter, setDecisionFilter] = useState<DecisionFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = logs.filter((entry) => {
    if (providerFilter !== 'all' && entry.provider !== providerFilter) return false;
    if (decisionFilter !== 'all' && entry.policyDecision !== decisionFilter) return false;
    return true;
  });

  return (
    <div className="space-y-3.5 px-3 py-3 pb-8 sm:px-4">
      <div className="flex items-center justify-between gap-2 rounded-[14px] border border-[#EBEBEB] bg-white px-4 py-3 shadow-[0_1px_2px_rgba(16,24,40,0.03)]">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-[#181818]">
            <Activity className="h-4.5 w-4.5" aria-hidden="true" />
          </span>
          <div>
            <h2 className="font-display text-[16px] font-extrabold text-[#181818]">
              Transparency & Audit Log
            </h2>
            <p className="text-[11.5px] text-[#5A626D]">
              Every policy decision, cart edit, sync step & warning
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          aria-label="Refresh activity log"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#EBEBEB] bg-[#F8FAFC] text-[#181818] transition hover:bg-slate-100 active:scale-95"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Filters */}
      <div className="space-y-2">
        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'zepto', label: 'Zepto' },
              { id: 'system', label: 'System' },
            ] as const
          ).map((pill) => {
            const active = providerFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setProviderFilter(pill.id)}
                className={`min-h-[40px] shrink-0 rounded-full border px-3.5 text-xs font-bold transition ${
                  active
                    ? 'border-[#181818] bg-[#181818] text-white'
                    : 'border-[#E2E8F0] bg-white text-[#4B5563] hover:bg-slate-50'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5">
          {(
            [
              { id: 'all', label: 'All Decisions' },
              { id: 'allowed', label: 'Allowed' },
              { id: 'prompted', label: 'Prompted' },
              { id: 'denied', label: 'Denied' },
              { id: 'info', label: 'Info' },
            ] as const
          ).map((pill) => {
            const active = decisionFilter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setDecisionFilter(pill.id)}
                className={`min-h-[36px] shrink-0 rounded-full border px-3 text-[11.5px] font-bold transition ${
                  active
                    ? 'border-[#0C831F] bg-[#F7FFF9] text-[#0A6E1A]'
                    : 'border-[#E2E8F0] bg-white text-[#5A626D] hover:bg-slate-50'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Log entries */}
      {isLoading && logs.length === 0 ? (
        <div className="space-y-2.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="skeleton-shimmer h-20 rounded-xl" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-[#EBEBEB] bg-white px-4 py-10 text-center">
          <p className="font-display text-sm font-bold text-[#181818]">No matching log events</p>
          <p className="mt-1 text-xs text-[#5A626D]">
            Try adding an item or running a cart sync to see real audit entries appear here.
          </p>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {filtered.map((entry) => {
            const style = getDecisionStyle(entry.policyDecision);
            const expanded = expandedId === entry.id;
            const hasDetails = entry.details && Object.keys(entry.details).length > 0;
            const storeLabel =
              entry.provider === 'system' ? 'System' : getStoreTheme(entry.provider).shortLabel;
            const storeDot =
              entry.provider === 'system' ? '#64748B' : getStoreTheme(entry.provider).dotColor;

            return (
              <li
                key={entry.id}
                className="overflow-hidden rounded-xl border border-[#EBEBEB] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
              >
                <div className="flex items-start gap-3 p-3">
                  <span className="mt-0.5 shrink-0">{style.icon}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide ${style.badge}`}
                      >
                        {style.label}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F6F8] px-2 py-0.5 text-[10.5px] font-bold text-[#374151]">
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: storeDot }}
                        />
                        {storeLabel}
                      </span>
                      <span className="font-mono text-[10.5px] font-medium text-[#5A626D]">
                        {entry.action}
                      </span>
                    </div>

                    <p className="mt-1.5 text-[13px] font-semibold leading-snug text-[#181818]">
                      {entry.summary}
                    </p>

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#66707D]">
                      <span className="tabular-nums">
                        {formatRelativeTime(entry.createdAt)} · {formatClockTime(entry.createdAt)}
                      </span>
                      {hasDetails && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : entry.id)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 text-[11px] font-bold text-[#0A6E1A] hover:bg-emerald-50"
                        >
                          {expanded ? 'Hide details' : 'Details'}
                          {expanded ? (
                            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {expanded && hasDetails && (
                  <pre className="max-h-48 overflow-auto border-t border-[#F1F3F5] bg-[#F8FAFC] px-3 py-2.5 font-mono text-[11px] leading-relaxed text-[#334155]">
                    {JSON.stringify(entry.details, null, 2)}
                  </pre>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
