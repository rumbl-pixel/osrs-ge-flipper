import type { MarketItem } from './types.ts';

export type MarketIndexId =
  | 'mega_rares'
  | 'pvm_gear'
  | 'pvm_supplies'
  | 'skilling'
  | 'bonds_staples';

export interface MarketIndexDefinition {
  id: MarketIndexId;
  name: string;
  description: string;
  itemIds: readonly number[];
}

export interface MarketIndexTopMover {
  id: number;
  name: string;
  icon: string;
  change24hPct: number;
}

export interface MarketIndexSummary {
  id: MarketIndexId;
  name: string;
  description: string;
  itemIds: readonly number[];
  matchedCount: number;
  avgChange24hPct: number | null;
  totalVolume24h: number;
  topMover: MarketIndexTopMover | null;
}

export const MARKET_INDEX_DEFINITIONS: readonly MarketIndexDefinition[] = [
  {
    id: 'mega_rares',
    name: 'Mega-Rares',
    description: 'Endgame raid weapons & BiS armour sets',
    itemIds: [
      20997, // Twisted bow
      27277, // Tumeken's shadow (uncharged)
      22486, // Scythe of vitur (uncharged)
      26382, // Torva full helm
      26384, // Torva platebody
      26386, // Torva platelegs
      21018, // Ancestral hat
      21021, // Ancestral robe top
      21024, // Ancestral robe bottom
      27226, // Masori mask
      27229, // Masori body
      27232, // Masori chaps
    ],
  },
  {
    id: 'pvm_gear',
    name: 'PvM Gear',
    description: 'Core slayer & bossing upgrades',
    itemIds: [
      4151,  // Abyssal whip
      26219, // Osmumten's fang
      11832, // Bandos chestplate
      11834, // Bandos tassets
      13239, // Primordial boots
      19553, // Amulet of torture
      19547, // Necklace of anguish
      13576, // Dragon warhammer
      22978, // Dragon hunter lance
    ],
  },
  {
    id: 'pvm_supplies',
    name: 'PvM Supplies',
    description: 'Potions, high-tier food & combat runes',
    itemIds: [
      2434,  // Prayer potion(4)
      3024,  // Super restore(4)
      6685,  // Saradomin brew(4)
      12695, // Super combat potion(4)
      13441, // Anglerfish
      391,   // Manta ray
      565,   // Blood rune
      560,   // Death rune
      566,   // Soul rune
    ],
  },
  {
    id: 'skilling',
    name: 'Skilling Mats',
    description: 'Prayer, Herblore, Smithing, Fletching & Crafting',
    itemIds: [
      536,   // Dragon bones
      22124, // Superior dragon bones
      257,   // Ranarr weed
      3000,  // Snapdragon
      451,   // Runite ore
      2353,  // Steel bar
      1513,  // Magic logs
      1619,  // Uncut ruby
      1617,  // Uncut diamond
      1747,  // Black dragonhide
    ],
  },
  {
    id: 'bonds_staples',
    name: 'Bonds & Staples',
    description: 'Bonds, utility runes, ammo & everyday staples',
    itemIds: [
      13190, // Old school bond
      561,   // Nature rune
      563,   // Law rune
      2,     // Cannonball
      385,   // Shark
      12934, // Zulrah's scales
      21326, // Amethyst arrow
      11230, // Dragon dart
    ],
  },
] as const;

export function computeMarketIndexes(items: readonly MarketItem[]): MarketIndexSummary[] {
  const byId = new Map<number, MarketItem>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  return MARKET_INDEX_DEFINITIONS.map((def) => {
    let matchedCount = 0;
    let changeSum = 0;
    let changeCount = 0;
    let totalVolume24h = 0;
    let topMover: MarketIndexTopMover | null = null;

    for (const id of def.itemIds) {
      const item = byId.get(id);
      if (!item) continue;

      matchedCount += 1;

      if (Number.isFinite(item.volume24h) && item.volume24h > 0) {
        totalVolume24h += item.volume24h;
      }

      if (item.change24hPct !== null && Number.isFinite(item.change24hPct)) {
        changeSum += item.change24hPct;
        changeCount += 1;

        if (
          topMover === null ||
          Math.abs(item.change24hPct) > Math.abs(topMover.change24hPct)
        ) {
          topMover = {
            id: item.id,
            name: item.name,
            icon: item.icon,
            change24hPct: item.change24hPct,
          };
        }
      }
    }

    const avgChange24hPct = changeCount > 0 ? changeSum / changeCount : null;

    return {
      id: def.id,
      name: def.name,
      description: def.description,
      itemIds: def.itemIds,
      matchedCount,
      avgChange24hPct,
      totalVolume24h,
      topMover,
    };
  });
}
