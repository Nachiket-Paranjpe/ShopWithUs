import {
  Apple,
  Baby,
  Beef,
  CakeSlice,
  Coffee,
  Cookie,
  CupSoda,
  Flame,
  LayoutGrid,
  Milk,
  RotateCcw,
  ShowerHead,
  Soup,
  Sparkles,
  UtensilsCrossed,
  Wheat,
  type LucideIcon,
} from 'lucide-react';
import { BUY_AGAIN_CATEGORY } from '@quicksync/shared';

interface CategoryStyle {
  icon: LucideIcon;
  bg: string;
  fg: string;
}

const DEFAULT_STYLE: CategoryStyle = {
  icon: LayoutGrid,
  bg: '#F3EEFA',
  fg: '#4B0C80',
};

const CATEGORY_STYLES: Record<string, CategoryStyle> = {
  All: { icon: LayoutGrid, bg: '#EFE7FA', fg: '#4B0C80' },
  [BUY_AGAIN_CATEGORY]: { icon: RotateCcw, bg: '#FFF0F5', fg: '#D80F58' },
  'Fruits & Vegetables': { icon: Apple, bg: '#ECFDF3', fg: '#15803D' },
  'Dairy, Bread & Eggs': { icon: Milk, bg: '#EFF6FF', fg: '#1D4ED8' },
  'Atta, Rice, Oil & Dals': { icon: Wheat, bg: '#FFF7ED', fg: '#C2410C' },
  'Masala & Dry Fruits': { icon: Flame, bg: '#FEF2F2', fg: '#B91C1C' },
  'Breakfast & Instant Food': { icon: Soup, bg: '#FEFCE8', fg: '#A16207' },
  'Snacks & Munchies': { icon: Cookie, bg: '#FFFBEB', fg: '#B45309' },
  'Cold Drinks & Juices': { icon: CupSoda, bg: '#ECFEFF', fg: '#0E7490' },
  'Tea, Coffee & Health': { icon: Coffee, bg: '#F5F3FF', fg: '#6D28D9' },
  'Bakery & Sweet Tooth': { icon: CakeSlice, bg: '#FDF2F8', fg: '#BE185D' },
  'Sauces & Spreads': { icon: UtensilsCrossed, bg: '#FFF1F2', fg: '#BE123C' },
  'Cleaning & Household': { icon: Sparkles, bg: '#F0FDFA', fg: '#0F766E' },
  'Personal Care & Bath': { icon: ShowerHead, bg: '#F0F9FF', fg: '#0369A1' },
  'Baby Care': { icon: Baby, bg: '#FAF5FF', fg: '#7E22CE' },
  'Frozen & Non-Veg': { icon: Beef, bg: '#FEF2F2', fg: '#991B1B' },
  // Instamart categories
  'Fresh Produce & Herbs': { icon: Apple, bg: '#ECFDF3', fg: '#15803D' },
  'Milk, Cheese & Bakery': { icon: Milk, bg: '#EFF6FF', fg: '#1D4ED8' },
  'Grains, Pulses & Oils': { icon: Wheat, bg: '#FFF7ED', fg: '#C2410C' },
  'Spices, Nuts & Seeds': { icon: Flame, bg: '#FEF2F2', fg: '#B91C1C' },
  'Morning Cereals & Noodles': { icon: Soup, bg: '#FEFCE8', fg: '#A16207' },
  'Chips, Namkeen & Popcorn': { icon: Cookie, bg: '#FFFBEB', fg: '#B45309' },
  'Sodas, Energy & Fruit Drinks': { icon: CupSoda, bg: '#ECFEFF', fg: '#0E7490' },
  'Gourmet Coffee & Teas': { icon: Coffee, bg: '#F5F3FF', fg: '#6D28D9' },
  'Chocolates, Mithai & Ice Cream': { icon: CakeSlice, bg: '#FDF2F8', fg: '#BE185D' },
  'Dips, Jams & Condiments': { icon: UtensilsCrossed, bg: '#FFF1F2', fg: '#BE123C' },
  'Home Hygiene & Laundry': { icon: Sparkles, bg: '#F0FDFA', fg: '#0F766E' },
  'Skin, Hair & Grooming': { icon: ShowerHead, bg: '#F0F9FF', fg: '#0369A1' },
  'Mom, Baby & Diapers': { icon: Baby, bg: '#FAF5FF', fg: '#7E22CE' },
  'Meats, Seafood & Frozen': { icon: Beef, bg: '#FEF2F2', fg: '#991B1B' },
};

interface CategoryGridProps {
  categories: string[];
  activeCategory: string;
  counts: Record<string, number>;
  totalAllCount: number;
  onSelect: (category: string) => void;
}

export function CategoryGrid({
  categories,
  activeCategory,
  counts,
  totalAllCount,
  onSelect,
}: CategoryGridProps) {
  return (
    <section
      aria-label="Shop by category"
      className="border-b border-[#EAE3F2] bg-white px-3 pb-3.5 pt-3 sm:px-4"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-[14px] font-extrabold text-[#1C1026]">
            Shop by Category
          </h2>
          <span className="tabular-nums rounded-full bg-[#F3EEFA] px-2 py-0.5 text-[10.5px] font-bold text-[#4B0C80]">
            {categories.length - (categories.includes('All') ? 1 : 0)} categories
          </span>
        </div>
        {activeCategory !== 'All' && (
          <button
            type="button"
            onClick={() => onSelect('All')}
            className="text-xs font-extrabold text-[#EF1362] hover:underline"
          >
            View all
          </button>
        )}
      </div>

      {/* Responsive wrapping grid — ALL categories visible at once, zero hidden horizontal scroll */}
      <div className="grid grid-cols-4 gap-2 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8">
        {categories.map((cat) => {
          const selected = activeCategory === cat;
          const style = CATEGORY_STYLES[cat] ?? DEFAULT_STYLE;
          const Icon = style.icon;
          const count = cat === 'All' ? totalAllCount : counts[cat] ?? 0;

          return (
            <button
              key={cat}
              type="button"
              onClick={() => onSelect(cat)}
              aria-pressed={selected}
              className={`group relative flex flex-col items-center gap-1.5 rounded-2xl border p-2 text-center transition active:scale-95 ${
                selected
                  ? 'border-[#EF1362] bg-[#FFF0F5] shadow-[0_2px_10px_rgba(239,19,98,0.16)]'
                  : 'border-[#F0EAF7] bg-[#FAF8FC] hover:border-[#D9CBEB] hover:bg-[#F3EEFA]'
              }`}
            >
              {count > 0 && (
                <span
                  className={`tabular-nums absolute right-1 top-1 flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 text-[9.5px] font-extrabold leading-none ${
                    selected
                      ? 'bg-[#EF1362] text-white'
                      : 'bg-white text-[#4B0C80] shadow-[0_1px_2px_rgba(46,0,82,0.12)]'
                  }`}
                >
                  {count}
                </span>
              )}

              <span
                style={{
                  backgroundColor: selected ? '#FFFFFF' : style.bg,
                  color: selected ? '#EF1362' : style.fg,
                }}
                className="flex h-11 w-11 items-center justify-center rounded-xl transition group-hover:scale-105"
              >
                <Icon className="h-5 w-5 stroke-[2.1]" aria-hidden="true" />
              </span>

              <span
                className={`line-clamp-2 text-[10.5px] leading-[1.2] ${
                  selected ? 'font-extrabold text-[#B80B4A]' : 'font-bold text-[#1C1026]'
                }`}
              >
                {cat}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
