import type { LedgerMatchItem, LedgerOpenBuyItem } from './ledger-summary.ts';

export type PortfolioTimeframe = '7D' | '30D' | '90D' | 'ALL';
export type ChartRange = '1D' | '1W' | '1M' | 'ALL';

export type OsrsCategory =
  | 'Runes'
  | 'Arrows'
  | 'Bolts'
  | 'Herblore'
  | 'PvM / Gear'
  | 'Bars'
  | 'Fletching'
  | 'Ores'
  | 'Supplies'
  | 'Other';

export const OSRS_CATEGORIES: readonly OsrsCategory[] = [
  'Runes',
  'Arrows',
  'Bolts',
  'Herblore',
  'PvM / Gear',
  'Bars',
  'Fletching',
  'Ores',
  'Supplies',
  'Other',
] as const;

export const CATEGORY_COLORS: Record<OsrsCategory, string> = {
  Runes: '#6366f1',
  Arrows: '#f59e0b',
  Bolts: '#38bdf8',
  Herblore: '#10b981',
  'PvM / Gear': '#f43f5e',
  Bars: '#94a3b8',
  Fletching: '#a855f7',
  Ores: '#d97706',
  Supplies: '#14b8a6',
  Other: '#64748b',
};

export interface PortfolioKpis {
  investedGp: number;
  profitGp: number;
  taxPaidGp: number;
  hitRatePct: number | null;
  roiPct: number | null;
  flipCount: number;
  winCount: number;
  lossCount: number;
  breakevenCount: number;
  openPositionsCount: number;
  openCapitalGp: number;
}

export interface CumulativeProfitPoint {
  bucketKey: string;
  label: string;
  timestampMs: number;
  periodProfit: number;
  cumulativeProfit: number;
  flipCount: number;
}

export interface CategorySpendSlice {
  category: OsrsCategory;
  color: string;
  spendGp: number;
  profitGp: number;
  flipCount: number;
  pct: number;
}

export interface CategorySpendSummary {
  totalSpendGp: number;
  slices: CategorySpendSlice[];
}

export interface HeatmapDay {
  dateKey: string;
  label: string;
  weekIndex: number;
  /** 0 = Mon, 1 = Tue, ..., 6 = Sun */
  dayOfWeek: number;
  flipCount: number;
  profitGp: number;
  intensity: 0 | 1 | 2 | 3 | 4;
  isFuture: boolean;
}

export interface HeatmapMonthHeader {
  weekIndex: number;
  label: string;
}

export interface HeatmapGrid {
  weeks: HeatmapDay[][];
  monthHeaders: HeatmapMonthHeader[];
  totalFlips: number;
  activeDays: number;
  maxFlipsInDay: number;
}

export interface TopItemProfit {
  itemId: number;
  itemName: string;
  iconFile: string;
  totalProfit: number;
  totalBuyCost: number;
  totalQuantity: number;
  flipCount: number;
  roiPct: number | null;
  barRatio: number;
}

export interface RecentFlipItem {
  id: string;
  itemId: number;
  itemName: string;
  accountName: string;
  iconFile: string;
  quantity: number;
  netProfit: number;
  buyCostTotal: number | null;
  closedAt: string;
  closedAtMs: number;
  relativeTime: string;
}

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

function isCompletedMatch(match: LedgerMatchItem): boolean {
  return match.status === 'matched' || match.status === 'confirmed';
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function toUtcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function toUtcHourKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:00`;
}

function formatUtcShortDate(ms: number): string {
  const d = new Date(ms);
  return `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function formatUtcFullDate(ms: number): string {
  const d = new Date(ms);
  return `${SHORT_MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function formatUtcHourLabel(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getUTCHours())}:00`;
}

function startOfUtcDayMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function startOfUtcHourMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours());
}

/**
 * Monday = 0, Tuesday = 1, ..., Sunday = 6 (UTC).
 */
function utcMondayDayOfWeek(ms: number): number {
  const dow = new Date(ms).getUTCDay(); // 0=Sun..6=Sat
  return (dow + 6) % 7;
}

export function buildIconLookup(
  marketItems: ReadonlyArray<{ id: number; icon: string }>
): Map<number, string> {
  const map = new Map<number, string>();
  for (const item of marketItems) {
    if (item.icon) {
      map.set(item.id, item.icon);
    }
  }
  return map;
}

export function resolveItemIconFile(
  itemId: number,
  itemName: string,
  iconLookup?: ReadonlyMap<number, string>
): string {
  const known = iconLookup?.get(itemId);
  if (known) return known;
  const trimmed = itemName.trim();
  return trimmed ? `${trimmed}.png` : 'Coins_10000.png';
}

/**
 * Classifies an OSRS item name into one of 10 high-signal trading categories.
 * Order carefully disambiguates overlapping terms (e.g. "Rune arrow" -> Arrows,
 * "Rune bar" -> Bars, "Rune platebody" -> PvM / Gear, "Blood rune" -> Runes).
 */
export function classifyOsrsItemCategory(itemName: string): OsrsCategory {
  const name = itemName.trim();
  if (!name) return 'Other';

  // 1. Runes & Rune Essence (explicit elemental/catalytic/combo rune names so "Rune scimitar" isn't caught)
  if (
    /\b(?:air|water|earth|fire|mind|body|cosmic|chaos|astral|nature|law|death|blood|soul|wrath|mist|dust|mud|smoke|steam|lava|sunfire|aether)\s+runes?\b/i.test(
      name
    ) ||
    /\b(?:pure|rune|daeyalt|dark)\s+essence\b/i.test(name) ||
    /\brune\s+pack\b/i.test(name)
  ) {
    return 'Runes';
  }

  // 2. Arrows (exclude arrow shafts -> Fletching)
  if (
    !/\barrow\s+shafts?\b/i.test(name) &&
    !/\bheadless\s+arrows?\b/i.test(name) &&
    /\b(?:arrows?|arrowtips?|arrowheads?)\b/i.test(name)
  ) {
    return 'Arrows';
  }

  // 3. Bolts
  if (/\b(?:bolts?|bolt\s+tips?|bolt\s+racks?)\b/i.test(name)) {
    return 'Bolts';
  }

  // 4. Bars (exclude chocolate/energy bars)
  if (
    !/\bchocolate\s+bar\b/i.test(name) &&
    /\b(?:bronze|iron|silver|steel|gold|mithril|adamantite|adamant|runite|rune|lovakite|elemental|blurite)\s+bars?\b/i.test(
      name
    )
  ) {
    return 'Bars';
  }

  // 5. Ores & Mining raw mats
  if (
    /\bores?\b/i.test(name) ||
    /\b(?:coal|uncut\s+\w+|volcanic\s+ash|saltpetre|sandstone|soft\s+clay|clay)\b/i.test(name) ||
    (/^amethyst$/i.test(name))
  ) {
    return 'Ores';
  }

  // 6. Herblore (herbs, potions, brews, restores, vials, secondaries)
  if (
    /\b(?:grimy|clean)\s+/i.test(name) ||
    /\b(?:guam|marrentill|tarromin|harralander|ranarr|toadflax|irit|avantoe|kwuarm|snapdragon|cadantine|lantadyme|dwarf\s+weed|torstol|huasca)\b/i.test(
      name
    ) ||
    /\b(?:potion|brew|restore|antifire|antivenom|anti-venom|antidote|stamina|super\s+combat|divine\s+super|divine\s+ranging|divine\s+bastion|divine\s+battlemage|divine\s+magic|bastion|battlemage|prayer\s+regen|goading|menaphite\s+remedy|sanfew\s+serum|zamorak\s+brew|saradomin\s+brew|super\s+attack|super\s+strength|super\s+defence|super\s+energy|ranging\s+potion|magic\s+potion|combat\s+potion|overload)\b/i.test(
      name
    ) ||
    /\(\s*unf\s*\)/i.test(name) ||
    /\b(?:vial\s+of|bird\s+nest|crushed\s+nest|red\s+spiders'\s+eggs|limpwurt\s+root|snape\s+grass|wine\s+of\s+zamorak|mort\s+myre\s+fungus|amylase\s+crystal|nihil\s+dust|lily\s+of\s+the\s+sands|aldarium|secondary|white\s+berries|potato\s+cactus|blue\s+dragon\s+scale|unicorn\s+horn\s+dust|eye\s+of\s+newt|swamp\s+tar|coconut\s+milk)\b/i.test(
      name
    )
  ) {
    return 'Herblore';
  }

  // 7. Fletching (logs, unstrung bows, bowstrings, shafts, feathers, dart tips, javelin heads)
  if (
    /\(\s*u\s*\)/i.test(name) ||
    /\b(?:logs?|bowstring|flax|arrow\s+shafts?|headless\s+arrows?|feathers?|dart\s+tips?|javelin\s+heads?|javelin\s+shaft|crossbow\s+string|limb|stock)\b/i.test(
      name
    ) ||
    /\b(?:oak|willow|maple|yew|magic|redwood)\s+(?:shortbow|longbow|shield)\b/i.test(name)
  ) {
    return 'Fletching';
  }

  // 8. PvM / Gear (weapons, armour, jewellery, boss uniques, darts/javelins)
  if (
    /\b(?:whip|scimitar|sword|rapier|mace|fang|scythe|twisted\s+bow|faerdhinen|blowpipe|crossbow|ballista|staff|wand|trident|sanguinesti|tumeken|kodai|sceptre|claws|maul|godsword|halberd|spear|hasta|lance|blade|dagger|axe|pickaxe|platebody|platelegs|plateskirt|chainbody|chestplate|tassets|helm|helmet|visage|shield|defender|buckler|ward|boots|gloves|vambraces|bracers|ring|amulet|necklace|bracelet|cape|robe|coif|chaps|mask|hood|bandos|armadyl|ancestral|virtus|masori|torva|inquisitor|justiciar|dharok|ahrim|karil|verac|guthan|torag|obsidian|barrows|zenyte|torture|anguish|torment|suffering|occult|fury|berserker|ultor|venator|bellator|magus|primordial|pegasian|eternal|ferocious|voidwaker|warhammer|zaryte|spectral|arcane|elysian|dragonfire|avernic|osmumten|elidinis|tonalztics|noxious|aranea|rancour|soulreaper|emberlight|scorching|purging|synapse|oathplate|blood\s+moon|blue\s+moon|eclipse\s+moon|hueycoatl|atlatl|macuahuitl|sunfire\s+fanatic|crystal\s+armour|crystal\s+weapon|enhanced\s+crystal|darts?|javelins?|bow|armour|armor|kiteshield|sq\s+shield|med\s+helm|full\s+helm|d'hide|dragonhide\s+(?:body|chaps|vamb))\b/i.test(
      name
    )
  ) {
    return 'PvM / Gear';
  }

  // 9. Supplies (food, bones, ashes, scales, ether, cannonballs, teleports, planks, seeds, hides, chinchompas)
  if (
    /\b(?:shark|manta\s+ray|anglerfish|karambwan|dark\s+crab|tuna\s+potato|sea\s+turtle|monkfish|lobster|swordfish|bass|trout|salmon|cooked|raw\s+|pizza|pie|cake|stew|bones?|ashes|scales|ether|chinchompa|teleport|tablet|plank|seed|sapling|dragonhide|leather|cannonball|blighted|compost|ultracompost|jug\s+of\s+wine|blood\s+shard|ancient\s+essence|implings?|orb|battlestaff|molten\s+glass|soda\s+ash|bucket\s+of\s+sand|flax|string)\b/i.test(
      name
    )
  ) {
    return 'Supplies';
  }

  return 'Other';
}

export function timeframeToChartRange(timeframe: PortfolioTimeframe): ChartRange {
  switch (timeframe) {
    case '7D':
      return '1W';
    case '30D':
      return '1M';
    case '90D':
    case 'ALL':
    default:
      return 'ALL';
  }
}

export function filterMatchesByTimeframe(
  matches: readonly LedgerMatchItem[],
  timeframe: PortfolioTimeframe,
  nowMs: number = Date.now()
): LedgerMatchItem[] {
  const completed = matches.filter(isCompletedMatch);
  if (timeframe === 'ALL') {
    return completed;
  }

  const days = timeframe === '7D' ? 7 : timeframe === '30D' ? 30 : 90;
  const cutoffMs = nowMs - days * MS_PER_DAY;

  return completed.filter((m) => {
    const ts = parseTimestampMs(m.closedAt);
    return ts !== null && ts >= cutoffMs;
  });
}

export function computePortfolioKpis(
  matches: readonly LedgerMatchItem[],
  openBuys: readonly LedgerOpenBuyItem[] = []
): PortfolioKpis {
  let investedGp = 0;
  let profitGp = 0;
  let taxPaidGp = 0;
  let flipCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let breakevenCount = 0;

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const profit = Number.isFinite(m.netProfit ?? NaN) ? (m.netProfit as number) : 0;
    const buyCost =
      m.buyCostTotal !== null && Number.isFinite(m.buyCostTotal) && m.buyCostTotal > 0
        ? m.buyCostTotal
        : 0;
    const tax = Number.isFinite(m.taxTotal) && m.taxTotal > 0 ? m.taxTotal : 0;

    investedGp += buyCost;
    profitGp += profit;
    taxPaidGp += tax;
    flipCount += 1;

    if (profit > 0) winCount += 1;
    else if (profit < 0) lossCount += 1;
    else breakevenCount += 1;
  }

  let openCapitalGp = 0;
  for (const buy of openBuys) {
    const qty = Number.isFinite(buy.remainingQty) && buy.remainingQty > 0 ? buy.remainingQty : 0;
    const price = Number.isFinite(buy.unitPrice) && buy.unitPrice > 0 ? buy.unitPrice : 0;
    openCapitalGp += qty * price;
  }

  const hitRatePct = flipCount > 0 ? (winCount / flipCount) * 100 : null;
  const roiPct = investedGp > 0 ? (profitGp / investedGp) * 100 : null;

  return {
    investedGp,
    profitGp,
    taxPaidGp,
    hitRatePct,
    roiPct,
    flipCount,
    winCount,
    lossCount,
    breakevenCount,
    openPositionsCount: openBuys.length,
    openCapitalGp,
  };
}

/**
 * Builds chronological cumulative profit + period P&L buckets for the
 * Cumulative Profit area/line + bar chart.
 */
export function buildCumulativeProfitSeries(
  matches: readonly LedgerMatchItem[],
  range: ChartRange,
  nowMs: number = Date.now()
): CumulativeProfitPoint[] {
  const dated: Array<{ ts: number; profit: number }> = [];

  const rangeCutoffMs =
    range === '1D'
      ? nowMs - MS_PER_DAY
      : range === '1W'
        ? nowMs - 7 * MS_PER_DAY
        : range === '1M'
          ? nowMs - 30 * MS_PER_DAY
          : null;

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const ts = parseTimestampMs(m.closedAt);
    if (ts === null) continue;
    if (rangeCutoffMs !== null && ts < rangeCutoffMs) continue;
    const profit = Number.isFinite(m.netProfit ?? NaN) ? (m.netProfit as number) : 0;
    dated.push({ ts, profit });
  }

  if (dated.length === 0) return [];
  dated.sort((a, b) => a.ts - b.ts);

  // 1D mode: hourly buckets from first trade in last 24h up to current hour
  if (range === '1D') {
    const byHour = new Map<string, { profit: number; count: number }>();
    for (const entry of dated) {
      const key = toUtcHourKey(entry.ts);
      const prev = byHour.get(key);
      if (prev) {
        prev.profit += entry.profit;
        prev.count += 1;
      } else {
        byHour.set(key, { profit: entry.profit, count: 1 });
      }
    }

    const startHour = startOfUtcHourMs(dated[0].ts);
    const endHour = Math.max(startOfUtcHourMs(dated[dated.length - 1].ts), startOfUtcHourMs(nowMs));
    const maxHours = 36;
    const spanHours = Math.min(maxHours, Math.max(0, Math.round((endHour - startHour) / MS_PER_HOUR)));

    const points: CumulativeProfitPoint[] = [];
    let running = 0;
    for (let i = 0; i <= spanHours; i++) {
      const bucketMs = startHour + i * MS_PER_HOUR;
      const key = toUtcHourKey(bucketMs);
      const agg = byHour.get(key);
      const periodProfit = agg?.profit ?? 0;
      const flipCount = agg?.count ?? 0;
      running += periodProfit;
      points.push({
        bucketKey: key,
        label: formatUtcHourLabel(bucketMs),
        timestampMs: bucketMs,
        periodProfit,
        cumulativeProfit: running,
        flipCount,
      });
    }
    return points;
  }

  const firstDayMs = startOfUtcDayMs(dated[0].ts);
  const lastTradeDayMs = startOfUtcDayMs(dated[dated.length - 1].ts);
  const endDayMs = range === 'ALL' ? lastTradeDayMs : Math.max(lastTradeDayMs, startOfUtcDayMs(nowMs));
  const totalDays = Math.max(0, Math.round((endDayMs - firstDayMs) / MS_PER_DAY));

  // If ALL range spans > 120 days, aggregate into weekly buckets (Monday-aligned) to keep SVG crisp
  if (range === 'ALL' && totalDays > 120) {
    const byWeek = new Map<number, { profit: number; count: number }>();
    for (const entry of dated) {
      const dayMs = startOfUtcDayMs(entry.ts);
      const weekStartMs = dayMs - utcMondayDayOfWeek(dayMs) * MS_PER_DAY;
      const prev = byWeek.get(weekStartMs);
      if (prev) {
        prev.profit += entry.profit;
        prev.count += 1;
      } else {
        byWeek.set(weekStartMs, { profit: entry.profit, count: 1 });
      }
    }

    const firstWeekMs = firstDayMs - utcMondayDayOfWeek(firstDayMs) * MS_PER_DAY;
    const lastWeekMs = lastTradeDayMs - utcMondayDayOfWeek(lastTradeDayMs) * MS_PER_DAY;
    const points: CumulativeProfitPoint[] = [];
    let running = 0;

    for (let wMs = firstWeekMs; wMs <= lastWeekMs; wMs += 7 * MS_PER_DAY) {
      const agg = byWeek.get(wMs);
      const periodProfit = agg?.profit ?? 0;
      const flipCount = agg?.count ?? 0;
      running += periodProfit;
      points.push({
        bucketKey: toUtcDateKey(wMs),
        label: formatUtcShortDate(wMs),
        timestampMs: wMs,
        periodProfit,
        cumulativeProfit: running,
        flipCount,
      });
    }
    return points;
  }

  // Daily buckets (1W, 1M, or ALL <= 120 days)
  const byDay = new Map<string, { profit: number; count: number }>();
  for (const entry of dated) {
    const key = toUtcDateKey(entry.ts);
    const prev = byDay.get(key);
    if (prev) {
      prev.profit += entry.profit;
      prev.count += 1;
    } else {
      byDay.set(key, { profit: entry.profit, count: 1 });
    }
  }

  const points: CumulativeProfitPoint[] = [];
  let running = 0;
  for (let i = 0; i <= totalDays; i++) {
    const dayMs = firstDayMs + i * MS_PER_DAY;
    const key = toUtcDateKey(dayMs);
    const agg = byDay.get(key);
    const periodProfit = agg?.profit ?? 0;
    const flipCount = agg?.count ?? 0;
    running += periodProfit;
    points.push({
      bucketKey: key,
      label: formatUtcShortDate(dayMs),
      timestampMs: dayMs,
      periodProfit,
      cumulativeProfit: running,
      flipCount,
    });
  }

  return points;
}

export function computeSpendByCategory(
  matches: readonly LedgerMatchItem[]
): CategorySpendSummary {
  const buckets = new Map<
    OsrsCategory,
    { spendGp: number; profitGp: number; flipCount: number }
  >();

  let totalSpendGp = 0;

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const spend =
      m.buyCostTotal !== null && Number.isFinite(m.buyCostTotal) && m.buyCostTotal > 0
        ? m.buyCostTotal
        : 0;
    const profit = Number.isFinite(m.netProfit ?? NaN) ? (m.netProfit as number) : 0;
    const category = classifyOsrsItemCategory(m.itemName);

    totalSpendGp += spend;
    const prev = buckets.get(category);
    if (prev) {
      prev.spendGp += spend;
      prev.profitGp += profit;
      prev.flipCount += 1;
    } else {
      buckets.set(category, { spendGp: spend, profitGp: profit, flipCount: 1 });
    }
  }

  const slices: CategorySpendSlice[] = Array.from(buckets.entries())
    .filter(([, agg]) => agg.spendGp > 0 || agg.flipCount > 0)
    .map(([category, agg]) => ({
      category,
      color: CATEGORY_COLORS[category],
      spendGp: agg.spendGp,
      profitGp: agg.profitGp,
      flipCount: agg.flipCount,
      pct: totalSpendGp > 0 ? (agg.spendGp / totalSpendGp) * 100 : 0,
    }))
    .sort((a, b) => {
      if (b.spendGp !== a.spendGp) return b.spendGp - a.spendGp;
      if (b.flipCount !== a.flipCount) return b.flipCount - a.flipCount;
      return a.category.localeCompare(b.category);
    });

  return {
    totalSpendGp,
    slices,
  };
}

/**
 * Builds a 13-week GitHub-style Monday-to-Sunday activity heatmap ending on the
 * current UTC week.
 */
export function buildTradingActivityHeatmap(
  matches: readonly LedgerMatchItem[],
  nowMs: number = Date.now(),
  numWeeks = 13
): HeatmapGrid {
  const safeWeeks = Math.max(1, Math.floor(numWeeks));
  const todayStartMs = startOfUtcDayMs(nowMs);
  const currentWeekMondayMs = todayStartMs - utcMondayDayOfWeek(todayStartMs) * MS_PER_DAY;
  const gridStartMs = currentWeekMondayMs - (safeWeeks - 1) * 7 * MS_PER_DAY;
  const gridEndMs = currentWeekMondayMs + 6 * MS_PER_DAY;

  const byDate = new Map<string, { count: number; profit: number }>();

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const ts = parseTimestampMs(m.closedAt);
    if (ts === null) continue;
    const dayMs = startOfUtcDayMs(ts);
    if (dayMs < gridStartMs || dayMs > gridEndMs) continue;

    const key = toUtcDateKey(dayMs);
    const profit = Number.isFinite(m.netProfit ?? NaN) ? (m.netProfit as number) : 0;
    const prev = byDate.get(key);
    if (prev) {
      prev.count += 1;
      prev.profit += profit;
    } else {
      byDate.set(key, { count: 1, profit });
    }
  }

  let maxFlipsInDay = 0;
  let totalFlips = 0;
  let activeDays = 0;
  for (const agg of byDate.values()) {
    if (agg.count > maxFlipsInDay) maxFlipsInDay = agg.count;
    totalFlips += agg.count;
    if (agg.count > 0) activeDays += 1;
  }

  const weeks: HeatmapDay[][] = [];
  const monthHeaders: HeatmapMonthHeader[] = [];
  let lastMonth = -1;

  for (let w = 0; w < safeWeeks; w++) {
    const weekDays: HeatmapDay[] = [];
    const weekMondayMs = gridStartMs + w * 7 * MS_PER_DAY;
    const weekMonth = new Date(weekMondayMs).getUTCMonth();

    if (weekMonth !== lastMonth) {
      // Avoid crowding consecutive week columns at the left edge
      const prevHeader = monthHeaders[monthHeaders.length - 1];
      if (!prevHeader || w - prevHeader.weekIndex >= 2) {
        monthHeaders.push({ weekIndex: w, label: SHORT_MONTHS[weekMonth] });
      }
      lastMonth = weekMonth;
    }

    for (let d = 0; d < 7; d++) {
      const dayMs = weekMondayMs + d * MS_PER_DAY;
      const dateKey = toUtcDateKey(dayMs);
      const agg = byDate.get(dateKey);
      const flipCount = agg?.count ?? 0;
      const profitGp = agg?.profit ?? 0;
      const isFuture = dayMs > todayStartMs;

      let intensity: 0 | 1 | 2 | 3 | 4 = 0;
      if (flipCount > 0 && maxFlipsInDay > 0) {
        const ratio = flipCount / maxFlipsInDay;
        if (ratio > 0.75) intensity = 4;
        else if (ratio > 0.5) intensity = 3;
        else if (ratio > 0.25) intensity = 2;
        else intensity = 1;
      }

      weekDays.push({
        dateKey,
        label: formatUtcFullDate(dayMs),
        weekIndex: w,
        dayOfWeek: d,
        flipCount,
        profitGp,
        intensity,
        isFuture,
      });
    }

    weeks.push(weekDays);
  }

  return {
    weeks,
    monthHeaders,
    totalFlips,
    activeDays,
    maxFlipsInDay,
  };
}

export function computeTopItemsByProfit(
  matches: readonly LedgerMatchItem[],
  iconLookup?: ReadonlyMap<number, string>,
  limit = 6
): TopItemProfit[] {
  const byItem = new Map<
    string,
    {
      itemId: number;
      itemName: string;
      totalProfit: number;
      totalBuyCost: number;
      totalQuantity: number;
      flipCount: number;
    }
  >();

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const key = m.itemId > 0 ? `id:${m.itemId}` : `name:${m.itemName.toLowerCase()}`;
    const profit = Number.isFinite(m.netProfit ?? NaN) ? (m.netProfit as number) : 0;
    const buyCost =
      m.buyCostTotal !== null && Number.isFinite(m.buyCostTotal) && m.buyCostTotal > 0
        ? m.buyCostTotal
        : 0;
    const qty = Number.isFinite(m.quantity) && m.quantity > 0 ? m.quantity : 0;

    const prev = byItem.get(key);
    if (prev) {
      prev.totalProfit += profit;
      prev.totalBuyCost += buyCost;
      prev.totalQuantity += qty;
      prev.flipCount += 1;
    } else {
      byItem.set(key, {
        itemId: m.itemId,
        itemName: m.itemName,
        totalProfit: profit,
        totalBuyCost: buyCost,
        totalQuantity: qty,
        flipCount: 1,
      });
    }
  }

  const sorted = Array.from(byItem.values()).sort((a, b) => {
    if (b.totalProfit !== a.totalProfit) return b.totalProfit - a.totalProfit;
    if (b.flipCount !== a.flipCount) return b.flipCount - a.flipCount;
    return a.itemName.localeCompare(b.itemName);
  });

  const top = sorted.slice(0, Math.max(0, limit));
  const maxAbsPositive = top.reduce(
    (max, item) => (item.totalProfit > max ? item.totalProfit : max),
    0
  );

  return top.map((item) => ({
    itemId: item.itemId,
    itemName: item.itemName,
    iconFile: resolveItemIconFile(item.itemId, item.itemName, iconLookup),
    totalProfit: item.totalProfit,
    totalBuyCost: item.totalBuyCost,
    totalQuantity: item.totalQuantity,
    flipCount: item.flipCount,
    roiPct: item.totalBuyCost > 0 ? (item.totalProfit / item.totalBuyCost) * 100 : null,
    barRatio:
      maxAbsPositive > 0 && item.totalProfit > 0
        ? Math.min(1, item.totalProfit / maxAbsPositive)
        : 0,
  }));
}

export function formatRelativeTime(
  timestampMs: number,
  nowMs: number = Date.now()
): string {
  if (!Number.isFinite(timestampMs) || !Number.isFinite(nowMs)) return '—';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));

  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  const diffWeeks = Math.floor(diffDays / 7);
  if (diffWeeks < 5) return `${diffWeeks}w ago`;
  const diffMonths = Math.floor(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo ago`;
  const diffYears = Math.floor(diffDays / 365);
  return `${diffYears}y ago`;
}

export function computeRecentFlips(
  matches: readonly LedgerMatchItem[],
  iconLookup?: ReadonlyMap<number, string>,
  limit = 6,
  nowMs: number = Date.now()
): RecentFlipItem[] {
  const completed: Array<{ match: LedgerMatchItem; ts: number }> = [];

  for (const m of matches) {
    if (!isCompletedMatch(m)) continue;
    const ts = parseTimestampMs(m.closedAt) ?? 0;
    completed.push({ match: m, ts });
  }

  completed.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    return b.match.id.localeCompare(a.match.id);
  });

  return completed.slice(0, Math.max(0, limit)).map(({ match, ts }) => ({
    id: match.id,
    itemId: match.itemId,
    itemName: match.itemName,
    accountName: match.accountName,
    iconFile: resolveItemIconFile(match.itemId, match.itemName, iconLookup),
    quantity: match.quantity,
    netProfit: Number.isFinite(match.netProfit ?? NaN) ? (match.netProfit as number) : 0,
    buyCostTotal: match.buyCostTotal,
    closedAt: match.closedAt,
    closedAtMs: ts,
    relativeTime: ts > 0 ? formatRelativeTime(ts, nowMs) : '—',
  }));
}
