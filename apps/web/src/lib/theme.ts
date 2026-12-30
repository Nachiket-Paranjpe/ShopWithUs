import type { ProviderId, SourceType } from '@quicksync/shared';

export type StoreFilter = 'all' | ProviderId;

export interface StoreTheme {
  id: StoreFilter;
  label: string;
  shortLabel: string;
  headerBg: string;
  headerText: string;
  headerSubText: string;
  headerChipBg: string;
  ctaBg: string;
  ctaHoverBg: string;
  ctaText: string;
  ctaTextOnWhite: string;
  softWash: string;
  borderTint: string;
  dotColor: string;
  badgeLetter: string;
}

export const STORE_THEMES: Record<StoreFilter, StoreTheme> = {
  all: {
    id: 'all',
    label: 'All Stores',
    shortLabel: 'All',
    headerBg: '#0C831F',
    headerText: '#FFFFFF',
    headerSubText: 'rgba(255,255,255,0.88)',
    headerChipBg: 'rgba(255,255,255,0.16)',
    ctaBg: '#0C831F',
    ctaHoverBg: '#096B19',
    ctaText: '#FFFFFF',
    ctaTextOnWhite: '#0A6E1A',
    softWash: '#F7FFF9',
    borderTint: '#BFE6C6',
    dotColor: '#0C831F',
    badgeLetter: 'A',
  },
  blinkit: {
    id: 'blinkit',
    label: 'Blinkit',
    shortLabel: 'Blinkit',
    headerBg: '#F8CB46',
    headerText: '#181818',
    headerSubText: '#3A3214',
    headerChipBg: 'rgba(24,24,24,0.09)',
    ctaBg: '#0C831F',
    ctaHoverBg: '#096B19',
    ctaText: '#FFFFFF',
    ctaTextOnWhite: '#0A6E1A',
    softWash: '#F7FFF9',
    borderTint: '#BFE6C6',
    dotColor: '#D4A000',
    badgeLetter: 'B',
  },
  zepto: {
    id: 'zepto',
    label: 'Zepto',
    shortLabel: 'Zepto',
    headerBg: '#3C006B',
    headerText: '#FFFFFF',
    headerSubText: 'rgba(255,255,255,0.88)',
    headerChipBg: 'rgba(255,255,255,0.16)',
    ctaBg: '#EF1362',
    ctaHoverBg: '#D40E55',
    ctaText: '#FFFFFF',
    ctaTextOnWhite: '#D80F58',
    softWash: '#FFF0F5',
    borderTint: '#FBC7DA',
    dotColor: '#7C1FB8',
    badgeLetter: 'Z',
  },
  instamart: {
    id: 'instamart',
    label: 'Instamart',
    shortLabel: 'Instamart',
    headerBg: '#FC8019',
    headerText: '#FFFFFF',
    headerSubText: 'rgba(255,255,255,0.9)',
    headerChipBg: 'rgba(255,255,255,0.18)',
    ctaBg: '#E66A00',
    ctaHoverBg: '#CC5E00',
    ctaText: '#FFFFFF',
    ctaTextOnWhite: '#C25500',
    softWash: '#FFF4EB',
    borderTint: '#FFD2AD',
    dotColor: '#FC8019',
    badgeLetter: 'I',
  },
};

export const STORE_ORDER: ProviderId[] = ['zepto', 'instamart'];

export function getStoreTheme(store: StoreFilter): StoreTheme {
  return STORE_THEMES[store] ?? STORE_THEMES.all;
}

export function getSourceLabel(sourceType: SourceType): {
  label: string;
  shortLabel: string;
  description: string;
  bgClass: string;
  textClass: string;
  borderClass: string;
  dotClass: string;
} {
  switch (sourceType) {
    case 'live_mcp':
      return {
        label: 'Live',
        shortLabel: 'Live',
        description: 'Live catalog data',
        bgClass: 'bg-emerald-50',
        textClass: 'text-emerald-800',
        borderClass: 'border-emerald-200',
        dotClass: 'bg-emerald-600',
      };
    case 'aggregator_api':
      return {
        label: 'API',
        shortLabel: 'API',
        description: 'Read-only aggregator API response',
        bgClass: 'bg-sky-50',
        textClass: 'text-sky-800',
        borderClass: 'border-sky-200',
        dotClass: 'bg-sky-600',
      };
    case 'deep_link_only':
    default:
      return {
        label: 'Deep-Link',
        shortLabel: 'Deep-Link',
        description: 'No public write-cart API; checklist handoff to store app',
        bgClass: 'bg-amber-50',
        textClass: 'text-amber-900',
        borderClass: 'border-amber-200',
        dotClass: 'bg-amber-500',
      };
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function createPlaceholderDataUrl(label: string, color = '#0C831F'): string {
  const initials = label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" rx="18" fill="#F4F6F8"/><circle cx="80" cy="80" r="40" fill="${color}" fill-opacity="0.12"/><text x="80" y="90" text-anchor="middle" font-family="system-ui,sans-serif" font-size="30" font-weight="700" fill="${color}">${initials || 'QS'}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('QS', 'SW'))}`;
}
