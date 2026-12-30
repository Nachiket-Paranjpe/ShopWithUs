import type { CATALOG_CATEGORIES } from '@quicksync/shared';

interface ArtTheme {
  bg: string;
  accent: string;
  badge: string;
  icon: (accent: string) => string;
}

const PALETTES: Array<{ bg: string; accent: string; badge: string }> = [
  { bg: '#FFF1F2', accent: '#E11D48', badge: '#9F1239' },
  { bg: '#ECFDF5', accent: '#059669', badge: '#065F46' },
  { bg: '#FEF3C7', accent: '#D97706', badge: '#92400E' },
  { bg: '#EFF6FF', accent: '#2563EB', badge: '#1E40AF' },
  { bg: '#F5F3FF', accent: '#7C3AED', badge: '#5B21B6' },
  { bg: '#FFF7ED', accent: '#EA580C', badge: '#9A3412' },
  { bg: '#FDF2F8', accent: '#DB2777', badge: '#9D174D' },
  { bg: '#ECFEFF', accent: '#0891B2', badge: '#155E75' },
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pickShapeSvg(nameLower: string, category: string, accent: string): string {
  // Produce shapes
  if (nameLower.includes('tomato') || nameLower.includes('apple') || nameLower.includes('pomegranate') || nameLower.includes('orange')) {
    return `
      <circle cx="120" cy="112" r="42" fill="${accent}" opacity="0.92"/>
      <ellipse cx="105" cy="96" rx="12" ry="7" fill="#FFFFFF" opacity="0.35" transform="rotate(-25 105 96)"/>
      <path d="M120 68 C118 54, 130 48, 138 54 C132 62, 125 66, 120 68 Z" fill="#15803D"/>
      <path d="M120 68 C112 58, 102 60, 100 66 C108 70, 115 70, 120 68 Z" fill="#22C55E"/>
    `;
  }
  if (nameLower.includes('banana')) {
    return `
      <path d="M72 132 C92 152, 146 146, 164 92 C156 88, 148 92, 142 104 C128 128, 96 132, 76 122 Z" fill="#FACC15" stroke="#CA8A04" stroke-width="3"/>
      <path d="M84 118 C102 134, 140 128, 154 84" fill="none" stroke="#FEF08A" stroke-width="4" stroke-linecap="round"/>
    `;
  }
  if (nameLower.includes('milk') || nameLower.includes('buttermilk') || nameLower.includes('lassi') || nameLower.includes('juice')) {
    return `
      <path d="M90 78 L104 56 L136 56 L150 78 L150 156 L90 156 Z" fill="#FFFFFF" stroke="${accent}" stroke-width="4" stroke-linejoin="round"/>
      <rect x="90" y="96" width="60" height="36" fill="${accent}" opacity="0.18"/>
      <rect x="104" y="48" width="32" height="10" rx="3" fill="${accent}"/>
    `;
  }
  if (nameLower.includes('egg')) {
    return `
      <ellipse cx="96" cy="112" rx="22" ry="28" fill="#FDE68A" stroke="#D97706" stroke-width="3"/>
      <ellipse cx="140" cy="116" rx="22" ry="28" fill="#FEF3C7" stroke="#D97706" stroke-width="3"/>
      <ellipse cx="118" cy="96" rx="20" ry="26" fill="#FDE68A" stroke="#D97706" stroke-width="3"/>
    `;
  }
  if (nameLower.includes('bread') || nameLower.includes('pav') || nameLower.includes('bun') || nameLower.includes('cake') || nameLower.includes('brownie')) {
    return `
      <path d="M74 102 C74 74, 166 74, 166 102 L160 148 L80 148 Z" fill="#F59E0B" opacity="0.25" stroke="#B45309" stroke-width="4" stroke-linejoin="round"/>
      <path d="M88 100 C98 88, 142 88, 152 100" fill="none" stroke="#B45309" stroke-width="3" stroke-linecap="round"/>
    `;
  }
  if (nameLower.includes('oil') || nameLower.includes('cola') || nameLower.includes('sprite') || nameLower.includes('pepsi') || nameLower.includes('water') || nameLower.includes('shampoo') || nameLower.includes('cleaner') || nameLower.includes('ketchup') || nameLower.includes('sauce')) {
    return `
      <rect x="106" y="48" width="28" height="12" rx="3" fill="${accent}"/>
      <path d="M108 60 L132 60 L144 84 L144 156 L96 156 L96 84 Z" fill="#FFFFFF" stroke="${accent}" stroke-width="4" stroke-linejoin="round"/>
      <rect x="100" y="96" width="40" height="36" rx="6" fill="${accent}" opacity="0.22"/>
    `;
  }
  if (nameLower.includes('tea') || nameLower.includes('coffee') || nameLower.includes('soup') || nameLower.includes('noodle') || nameLower.includes('maggi')) {
    return `
      <path d="M76 104 L164 104 C162 140, 144 154, 120 154 C96 154, 78 140, 76 104 Z" fill="#FFFFFF" stroke="${accent}" stroke-width="4"/>
      <path d="M102 84 Q106 72 102 62 M120 84 Q124 70 120 58 M138 84 Q142 72 138 62" fill="none" stroke="${accent}" stroke-width="3" stroke-linecap="round" opacity="0.7"/>
    `;
  }
  if (nameLower.includes('chocolate') || nameLower.includes('biscuit') || nameLower.includes('cookie')) {
    return `
      <rect x="82" y="64" width="76" height="92" rx="10" fill="#78350F" opacity="0.9"/>
      <line x1="82" y1="95" x2="158" y2="95" stroke="#FEF3C7" stroke-width="2" opacity="0.4"/>
      <line x1="82" y1="125" x2="158" y2="125" stroke="#FEF3C7" stroke-width="2" opacity="0.4"/>
      <line x1="120" y1="64" x2="120" y2="156" stroke="#FEF3C7" stroke-width="2" opacity="0.4"/>
    `;
  }
  if (
    category === 'Masala & Dry Fruits' ||
    category === 'Atta, Rice, Oil & Dals' ||
    category === 'Spices, Nuts & Seeds' ||
    category === 'Grains, Pulses & Oils'
  ) {
    return `
      <path d="M84 82 L156 82 L162 154 L78 154 Z" fill="#FFFFFF" stroke="${accent}" stroke-width="4" stroke-linejoin="round"/>
      <path d="M92 82 L84 62 L156 62 L148 82" fill="${accent}" opacity="0.22" stroke="${accent}" stroke-width="3"/>
      <circle cx="120" cy="118" r="18" fill="${accent}" opacity="0.25"/>
    `;
  }
  // Default crisp pouch / box package shape
  return `
    <rect x="80" y="62" width="80" height="94" rx="12" fill="#FFFFFF" stroke="${accent}" stroke-width="4"/>
    <rect x="80" y="62" width="80" height="24" rx="10" fill="${accent}" opacity="0.18"/>
    <circle cx="120" cy="120" r="20" fill="${accent}" opacity="0.2"/>
  `;
}

export function renderSkuArtSvg(params: {
  sku: string;
  name: string;
  brand: string;
  packSize: string;
  category: string;
}): string {
  const idx = hashString(params.sku) % PALETTES.length;
  const palette = PALETTES[idx];
  const shortBrand = escapeXml(params.brand.slice(0, 14).toUpperCase());
  const shortPack = escapeXml(params.packSize.slice(0, 12));
  const shape = pickShapeSvg(params.name.toLowerCase(), params.category, palette.accent);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" role="img" aria-label="${escapeXml(params.name)}">
  <rect width="240" height="240" rx="20" fill="${palette.bg}"/>
  <circle cx="120" cy="110" r="76" fill="#FFFFFF" opacity="0.72"/>
  ${shape}
  <rect x="24" y="176" width="192" height="40" rx="12" fill="#FFFFFF" stroke="${palette.accent}" stroke-opacity="0.28"/>
  <text x="120" y="194" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="11" font-weight="800" fill="${palette.badge}">${shortBrand}</text>
  <text x="120" y="209" text-anchor="middle" font-family="system-ui, -apple-system, Segoe UI, sans-serif" font-size="11" font-weight="700" fill="#475569">${shortPack}</text>
</svg>`;
}
