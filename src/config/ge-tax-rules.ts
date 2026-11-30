/**
 * OSRS Grand Exchange Tax Rules Configuration
 *
 * Kept separate from engine logic so Jagex rate/cap/exemption changes
 * only require updating this config.
 *
 * Sources:
 * - OSRS Wiki Grand Exchange Tax rules (2% from 29 May 2025, 1% from 9 Dec 2021,
 *   5,000,000 GP cap per item, floor rounding per item).
 * - Exempt item IDs verified against live OSRS Wiki /mapping and
 *   reference/flipping-utilities/src/main/java/com/flippingutilities/utilities/Constants.java.
 */

export interface GeTaxEra {
  id: string;
  /** Inclusive UTC ISO timestamp when this tax regime took effect. */
  effectiveFrom: string;
  /** Sell tax rate (e.g. 0.02 = 2%). */
  rate: number;
  /** Maximum tax in GP per single item (5,000,000 GP). */
  capPerItem: number;
  /** Items selling strictly below this per-item GP threshold pay 0 tax (floor(p * rate) === 0). */
  exemptBelowPrice: number;
  /** Item IDs explicitly exempt from GE tax in this era regardless of price. */
  exemptItemIds: ReadonlySet<number>;
}

export interface GeTaxRulesConfig {
  /** Ordered chronologically or any order (sorted automatically by effectiveFrom). */
  eras: readonly GeTaxEra[];
}

/** Original 13 items exempt since GE tax launched on 9 Dec 2021. */
export const ORIGINAL_EXEMPT_ITEM_IDS: readonly number[] = [
  1755, // Chisel
  5325, // Gardening trowel
  2347, // Hammer
  1733, // Needle
  13190, // Old school bond
  233, // Pestle and mortar
  5341, // Rake
  8794, // Saw
  5329, // Secateurs
  5343, // Seed dibber
  1735, // Shears
  952, // Spade
  5331, // Watering can
];

/** Additional 34 starter/low-tier consumables & teleports made exempt on 29 May 2025. */
export const MAY_2025_EXEMPT_ITEM_IDS: readonly number[] = [
  8011, // Ardougne teleport (tablet)
  365, // Bass
  2309, // Bread
  882, // Bronze arrow
  806, // Bronze dart
  1891, // Cake
  8010, // Camelot teleport (tablet)
  28824, // Civitas illa fortis teleport
  2140, // Cooked chicken
  2142, // Cooked meat
  3008, // Energy potion(4)
  3010, // Energy potion(3)
  3012, // Energy potion(2)
  3014, // Energy potion(1)
  8009, // Falador teleport (tablet)
  3853, // Games necklace(8)
  347, // Herring
  884, // Iron arrow
  807, // Iron dart
  28790, // Kourend castle teleport (tablet)
  379, // Lobster
  8008, // Lumbridge teleport (tablet)
  355, // Mackerel
  2327, // Meat pie
  558, // Mind rune
  351, // Pike
  2552, // Ring of dueling(8)
  329, // Salmon
  315, // Shrimps
  886, // Steel arrow
  808, // Steel dart
  8013, // Teleport to house (tablet)
  361, // Tuna
  8007, // Varrock teleport (tablet)
];

export const DEFAULT_GE_TAX_RULES: GeTaxRulesConfig = {
  eras: [
    {
      id: 'pre_tax',
      effectiveFrom: '1970-01-01T00:00:00Z',
      rate: 0,
      capPerItem: 0,
      exemptBelowPrice: Number.MAX_SAFE_INTEGER,
      exemptItemIds: new Set<number>(),
    },
    {
      id: 'era_1pct_2021',
      effectiveFrom: '2021-12-09T11:30:00Z',
      rate: 0.01,
      capPerItem: 5_000_000,
      exemptBelowPrice: 100,
      exemptItemIds: new Set<number>(ORIGINAL_EXEMPT_ITEM_IDS),
    },
    {
      id: 'era_2pct_2025',
      effectiveFrom: '2025-05-29T10:30:00Z',
      rate: 0.02,
      capPerItem: 5_000_000,
      exemptBelowPrice: 50,
      exemptItemIds: new Set<number>([
        ...ORIGINAL_EXEMPT_ITEM_IDS,
        ...MAY_2025_EXEMPT_ITEM_IDS,
      ]),
    },
  ],
};

export function getTaxEraForTimestamp(
  occurredAt: string | Date,
  rules: GeTaxRulesConfig = DEFAULT_GE_TAX_RULES
): GeTaxEra {
  const ts = typeof occurredAt === 'string' ? Date.parse(occurredAt) : occurredAt.getTime();
  const targetMs = Number.isFinite(ts) ? ts : Date.now();

  const sorted = [...rules.eras].sort(
    (a, b) => Date.parse(a.effectiveFrom) - Date.parse(b.effectiveFrom)
  );

  let active = sorted[0];
  for (const era of sorted) {
    if (Date.parse(era.effectiveFrom) <= targetMs) {
      active = era;
    }
  }
  return active;
}

export interface CalculateGeTaxParams {
  side: 'buy' | 'sell';
  unitPrice: number;
  quantity: number;
  itemId?: number;
  occurredAt?: string | Date;
  rules?: GeTaxRulesConfig;
}

export interface CalculateGeTaxResult {
  eraId: string;
  isExempt: boolean;
  taxPerItem: number;
  taxTotal: number;
  grossTotal: number;
  netTotal: number;
}

/**
 * Computes GE sell tax using the applicable historical/current era config.
 * Note: Tax is rounded down per item (`Math.floor(unitPrice * rate)`), capped per item,
 * and multiplied by `quantity`. Buys always incur 0 tax.
 */
export function calculateGeTax(params: CalculateGeTaxParams): CalculateGeTaxResult {
  const { side, unitPrice, quantity, itemId, occurredAt = new Date(), rules } = params;
  const safePrice = Number.isFinite(unitPrice) && unitPrice > 0 ? Math.floor(unitPrice) : 0;
  const safeQty = Number.isFinite(quantity) && quantity > 0 ? Math.floor(quantity) : 0;
  const grossTotal = safePrice * safeQty;
  const era = getTaxEraForTimestamp(occurredAt, rules);

  if (side === 'buy' || era.rate <= 0 || safeQty === 0) {
    return {
      eraId: era.id,
      isExempt: side === 'buy' || era.rate <= 0,
      taxPerItem: 0,
      taxTotal: 0,
      grossTotal,
      netTotal: grossTotal,
    };
  }

  const isExemptItem = itemId !== undefined && era.exemptItemIds.has(itemId);
  const isUnderThreshold = safePrice < era.exemptBelowPrice;

  if (isExemptItem || isUnderThreshold) {
    return {
      eraId: era.id,
      isExempt: true,
      taxPerItem: 0,
      taxTotal: 0,
      grossTotal,
      netTotal: grossTotal,
    };
  }

  const taxPerItem = Math.min(Math.floor(safePrice * era.rate), era.capPerItem);
  const taxTotal = taxPerItem * safeQty;

  return {
    eraId: era.id,
    isExempt: taxPerItem === 0,
    taxPerItem,
    taxTotal,
    grossTotal,
    netTotal: grossTotal - taxTotal,
  };
}
