import { calculateGeTax } from '../config/ge-tax-rules.ts';
import type { MarketItem } from './types.ts';

export type ArbitrageCategory = 'set' | 'decant' | 'recipe';

export type ConversionDirection = 'box' | 'unpack' | 'decant' | 'craft';

export interface ConversionLeg {
  itemId: number;
  qty: number;
  label?: string;
}

export interface ConversionRecipe {
  id: string;
  category: ArbitrageCategory;
  name: string;
  direction?: ConversionDirection;
  inputs: ConversionLeg[];
  outputs: ConversionLeg[];
  note: string;
}

export interface EvaluatedArbitrageLeg {
  itemId: number;
  name: string;
  icon: string;
  qty: number;
  unitPrice: number;
  totalPrice: number;
  taxTotal: number;
  netTotal: number;
  volume1h: number;
}

export interface EvaluatedArbitrageOpportunity {
  recipe: ConversionRecipe;
  inputCost: number;
  outputGross: number;
  outputTax: number;
  outputNet: number;
  netProfit: number;
  roiPct: number;
  bottleneckVol1h: number;
  inputs: EvaluatedArbitrageLeg[];
  outputs: EvaluatedArbitrageLeg[];
}

interface ArmourSetSpec {
  key: string;
  name: string;
  setId: number;
  pieces: Array<{ itemId: number; label: string }>;
}

const ARMOUR_SETS: readonly ArmourSetSpec[] = [
  {
    key: 'dharoks',
    name: "Dharok's armour set",
    setId: 12877,
    pieces: [
      { itemId: 4716, label: "Dharok's helm" },
      { itemId: 4718, label: "Dharok's greataxe" },
      { itemId: 4720, label: "Dharok's platebody" },
      { itemId: 4722, label: "Dharok's platelegs" },
    ],
  },
  {
    key: 'guthans',
    name: "Guthan's armour set",
    setId: 12873,
    pieces: [
      { itemId: 4724, label: "Guthan's helm" },
      { itemId: 4726, label: "Guthan's warspear" },
      { itemId: 4728, label: "Guthan's platebody" },
      { itemId: 4730, label: "Guthan's chainskirt" },
    ],
  },
  {
    key: 'karils',
    name: "Karil's armour set",
    setId: 12883,
    pieces: [
      { itemId: 4732, label: "Karil's coif" },
      { itemId: 4734, label: "Karil's crossbow" },
      { itemId: 4736, label: "Karil's leathertop" },
      { itemId: 4738, label: "Karil's leatherskirt" },
    ],
  },
  {
    key: 'ahrims',
    name: "Ahrim's armour set",
    setId: 12881,
    pieces: [
      { itemId: 4708, label: "Ahrim's hood" },
      { itemId: 4710, label: "Ahrim's staff" },
      { itemId: 4712, label: "Ahrim's robetop" },
      { itemId: 4714, label: "Ahrim's robeskirt" },
    ],
  },
  {
    key: 'veracs',
    name: "Verac's armour set",
    setId: 12875,
    pieces: [
      { itemId: 4753, label: "Verac's helm" },
      { itemId: 4755, label: "Verac's flail" },
      { itemId: 4757, label: "Verac's brassard" },
      { itemId: 4759, label: "Verac's plateskirt" },
    ],
  },
  {
    key: 'torags',
    name: "Torag's armour set",
    setId: 12879,
    pieces: [
      { itemId: 4745, label: "Torag's helm" },
      { itemId: 4747, label: "Torag's hammers" },
      { itemId: 4749, label: "Torag's platebody" },
      { itemId: 4751, label: "Torag's platelegs" },
    ],
  },
  {
    key: 'justiciar',
    name: 'Justiciar armour set',
    setId: 22438,
    pieces: [
      { itemId: 22326, label: 'Justiciar faceguard' },
      { itemId: 22327, label: 'Justiciar chestguard' },
      { itemId: 22328, label: 'Justiciar legguards' },
    ],
  },
  {
    key: 'ancestral',
    name: 'Ancestral robes set',
    setId: 21049,
    pieces: [
      { itemId: 21018, label: 'Ancestral hat' },
      { itemId: 21021, label: 'Ancestral robe top' },
      { itemId: 21024, label: 'Ancestral robe bottom' },
    ],
  },
  {
    key: 'inquisitors',
    name: "Inquisitor's armour set",
    setId: 24488,
    pieces: [
      { itemId: 24419, label: "Inquisitor's great helm" },
      { itemId: 24420, label: "Inquisitor's hauberk" },
      { itemId: 24421, label: "Inquisitor's plateskirt" },
    ],
  },
  {
    key: 'virtus',
    name: 'Virtus armour set',
    setId: 31148,
    pieces: [
      { itemId: 26241, label: 'Virtus mask' },
      { itemId: 26243, label: 'Virtus robe top' },
      { itemId: 26245, label: 'Virtus robe bottom' },
    ],
  },
  {
    key: 'masori',
    name: 'Masori armour set (f)',
    setId: 27355,
    pieces: [
      { itemId: 27235, label: 'Masori mask (f)' },
      { itemId: 27238, label: 'Masori body (f)' },
      { itemId: 27241, label: 'Masori chaps (f)' },
    ],
  },
];

interface PotionDecantSpec {
  key: string;
  name: string;
  dose4Id: number;
  dose3Id: number;
  dose2Id: number;
}

const DECANT_POTIONS: readonly PotionDecantSpec[] = [
  { key: 'prayer', name: 'Prayer potion', dose4Id: 2434, dose3Id: 139, dose2Id: 141 },
  { key: 'super_restore', name: 'Super restore', dose4Id: 3024, dose3Id: 3026, dose2Id: 3028 },
  { key: 'saradomin_brew', name: 'Saradomin brew', dose4Id: 6685, dose3Id: 6687, dose2Id: 6689 },
  { key: 'super_combat', name: 'Super combat potion', dose4Id: 12695, dose3Id: 12697, dose2Id: 12699 },
  { key: 'stamina', name: 'Stamina potion', dose4Id: 12625, dose3Id: 12627, dose2Id: 12629 },
  { key: 'bastion', name: 'Bastion potion', dose4Id: 22461, dose3Id: 22464, dose2Id: 22467 },
  {
    key: 'divine_super_combat',
    name: 'Divine super combat potion',
    dose4Id: 23685,
    dose3Id: 23688,
    dose2Id: 23691,
  },
];

function buildSetRecipes(): ConversionRecipe[] {
  const recipes: ConversionRecipe[] = [];
  for (const set of ARMOUR_SETS) {
    const pieceLegs: ConversionLeg[] = set.pieces.map((p) => ({
      itemId: p.itemId,
      qty: 1,
      label: p.label,
    }));
    const setLeg: ConversionLeg = { itemId: set.setId, qty: 1, label: set.name };

    recipes.push({
      id: `set_box_${set.key}`,
      category: 'set',
      name: `Box ${set.name}`,
      direction: 'box',
      inputs: pieceLegs,
      outputs: [setLeg],
      note: 'Buy individual pieces and pack into a GE set box via the Grand Exchange clerk.',
    });

    recipes.push({
      id: `set_unpack_${set.key}`,
      category: 'set',
      name: `Unpack ${set.name}`,
      direction: 'unpack',
      inputs: [setLeg],
      outputs: pieceLegs,
      note: 'Buy the GE set box and unpack into individual pieces via the Grand Exchange clerk.',
    });
  }
  return recipes;
}

function buildDecantRecipes(): ConversionRecipe[] {
  const recipes: ConversionRecipe[] = [];
  for (const pot of DECANT_POTIONS) {
    recipes.push({
      id: `decant_3to4_${pot.key}`,
      category: 'decant',
      name: `${pot.name} 4x(3) -> 3x(4)`,
      direction: 'decant',
      inputs: [{ itemId: pot.dose3Id, qty: 4, label: `${pot.name}(3)` }],
      outputs: [{ itemId: pot.dose4Id, qty: 3, label: `${pot.name}(4)` }],
      note: 'Decant noted 3-dose potions into 4-dose potions for free at Bob Barter (GE).',
    });

    recipes.push({
      id: `decant_2to4_${pot.key}`,
      category: 'decant',
      name: `${pot.name} 2x(2) -> 1x(4)`,
      direction: 'decant',
      inputs: [{ itemId: pot.dose2Id, qty: 2, label: `${pot.name}(2)` }],
      outputs: [{ itemId: pot.dose4Id, qty: 1, label: `${pot.name}(4)` }],
      note: 'Decant noted 2-dose potions into 4-dose potions for free at Bob Barter (GE).',
    });
  }
  return recipes;
}

const CRAFT_RECIPES: readonly ConversionRecipe[] = [
  // Cannonballs
  {
    id: 'recipe_cannonballs',
    category: 'recipe',
    name: 'Smelt Cannonballs (1 bar -> 4)',
    direction: 'craft',
    inputs: [{ itemId: 2353, qty: 1, label: 'Steel bar' }],
    outputs: [{ itemId: 2, qty: 4, label: 'Steel cannonball' }],
    note: 'Requires Dwarf Cannon quest & ammo mould (double mould doubles speed).',
  },
  // Battlestaves
  {
    id: 'recipe_air_battlestaff',
    category: 'recipe',
    name: 'Craft Air battlestaff',
    direction: 'craft',
    inputs: [
      { itemId: 1391, qty: 1, label: 'Battlestaff' },
      { itemId: 573, qty: 1, label: 'Air orb' },
    ],
    outputs: [{ itemId: 1397, qty: 1, label: 'Air battlestaff' }],
    note: '66 Crafting. Attach Air orb to Battlestaff.',
  },
  {
    id: 'recipe_water_battlestaff',
    category: 'recipe',
    name: 'Craft Water battlestaff',
    direction: 'craft',
    inputs: [
      { itemId: 1391, qty: 1, label: 'Battlestaff' },
      { itemId: 571, qty: 1, label: 'Water orb' },
    ],
    outputs: [{ itemId: 1395, qty: 1, label: 'Water battlestaff' }],
    note: '54 Crafting. Attach Water orb to Battlestaff.',
  },
  {
    id: 'recipe_earth_battlestaff',
    category: 'recipe',
    name: 'Craft Earth battlestaff',
    direction: 'craft',
    inputs: [
      { itemId: 1391, qty: 1, label: 'Battlestaff' },
      { itemId: 575, qty: 1, label: 'Earth orb' },
    ],
    outputs: [{ itemId: 1399, qty: 1, label: 'Earth battlestaff' }],
    note: '58 Crafting. Attach Earth orb to Battlestaff.',
  },
  {
    id: 'recipe_fire_battlestaff',
    category: 'recipe',
    name: 'Craft Fire battlestaff',
    direction: 'craft',
    inputs: [
      { itemId: 1391, qty: 1, label: 'Battlestaff' },
      { itemId: 569, qty: 1, label: 'Fire orb' },
    ],
    outputs: [{ itemId: 1393, qty: 1, label: 'Fire battlestaff' }],
    note: '62 Crafting. Attach Fire orb to Battlestaff.',
  },
  // Unfinished potions
  {
    id: 'recipe_ranarr_unf',
    category: 'recipe',
    name: 'Mix Ranarr potion (unf)',
    direction: 'craft',
    inputs: [
      { itemId: 257, qty: 1, label: 'Ranarr weed' },
      { itemId: 227, qty: 1, label: 'Vial of water' },
    ],
    outputs: [{ itemId: 99, qty: 1, label: 'Ranarr potion (unf)' }],
    note: '30 Herblore (or Zahur in Nardah for 200 GP/pot with Desert Hard diary).',
  },
  {
    id: 'recipe_snapdragon_unf',
    category: 'recipe',
    name: 'Mix Snapdragon potion (unf)',
    direction: 'craft',
    inputs: [
      { itemId: 3000, qty: 1, label: 'Snapdragon' },
      { itemId: 227, qty: 1, label: 'Vial of water' },
    ],
    outputs: [{ itemId: 3004, qty: 1, label: 'Snapdragon potion (unf)' }],
    note: '63 Herblore (or Zahur in Nardah for 200 GP/pot).',
  },
  {
    id: 'recipe_toadflax_unf',
    category: 'recipe',
    name: 'Mix Toadflax potion (unf)',
    direction: 'craft',
    inputs: [
      { itemId: 2998, qty: 1, label: 'Toadflax' },
      { itemId: 227, qty: 1, label: 'Vial of water' },
    ],
    outputs: [{ itemId: 3002, qty: 1, label: 'Toadflax potion (unf)' }],
    note: '34 Herblore (or Zahur in Nardah for 200 GP/pot).',
  },
  // Godsword assembly
  {
    id: 'recipe_ags_assembly',
    category: 'recipe',
    name: 'Assemble Armadyl godsword',
    direction: 'craft',
    inputs: [
      { itemId: 11798, qty: 1, label: 'Godsword blade' },
      { itemId: 11810, qty: 1, label: 'Armadyl hilt' },
    ],
    outputs: [{ itemId: 11802, qty: 1, label: 'Armadyl godsword' }],
    note: 'Instant zero-requirement assembly: use hilt on Godsword blade.',
  },
  {
    id: 'recipe_bgs_assembly',
    category: 'recipe',
    name: 'Assemble Bandos godsword',
    direction: 'craft',
    inputs: [
      { itemId: 11798, qty: 1, label: 'Godsword blade' },
      { itemId: 11812, qty: 1, label: 'Bandos hilt' },
    ],
    outputs: [{ itemId: 11804, qty: 1, label: 'Bandos godsword' }],
    note: 'Instant zero-requirement assembly: use hilt on Godsword blade.',
  },
  {
    id: 'recipe_sgs_assembly',
    category: 'recipe',
    name: 'Assemble Saradomin godsword',
    direction: 'craft',
    inputs: [
      { itemId: 11798, qty: 1, label: 'Godsword blade' },
      { itemId: 11814, qty: 1, label: 'Saradomin hilt' },
    ],
    outputs: [{ itemId: 11806, qty: 1, label: 'Saradomin godsword' }],
    note: 'Instant zero-requirement assembly: use hilt on Godsword blade.',
  },
  {
    id: 'recipe_zgs_assembly',
    category: 'recipe',
    name: 'Assemble Zamorak godsword',
    direction: 'craft',
    inputs: [
      { itemId: 11798, qty: 1, label: 'Godsword blade' },
      { itemId: 11816, qty: 1, label: 'Zamorak hilt' },
    ],
    outputs: [{ itemId: 11808, qty: 1, label: 'Zamorak godsword' }],
    note: 'Instant zero-requirement assembly: use hilt on Godsword blade.',
  },
];

export const ARBITRAGE_RECIPES: readonly ConversionRecipe[] = [
  ...buildSetRecipes(),
  ...buildDecantRecipes(),
  ...CRAFT_RECIPES,
];

/**
 * Evaluates all conversion recipes against the current market snapshot.
 * - Input costs use `buyPrice` (Wiki `low`).
 * - Output revenue uses `sellPrice` (Wiki `high`), with exact 2% GE tax deducted per output
 *   via `calculateGeTax`.
 * - Recipes with any missing item or non-positive price are skipped.
 * - Results are sorted by `netProfit` descending.
 */
export function evaluateArbitrageRecipes(
  items: readonly MarketItem[],
  recipes: readonly ConversionRecipe[] = ARBITRAGE_RECIPES
): EvaluatedArbitrageOpportunity[] {
  const byId = new Map<number, MarketItem>();
  for (const item of items) {
    byId.set(item.id, item);
  }

  const results: EvaluatedArbitrageOpportunity[] = [];

  for (const recipe of recipes) {
    if (recipe.inputs.length === 0 || recipe.outputs.length === 0) {
      continue;
    }

    let missing = false;
    let inputCost = 0;
    let bottleneckVol1h = Number.POSITIVE_INFINITY;
    const evaluatedInputs: EvaluatedArbitrageLeg[] = [];

    for (const leg of recipe.inputs) {
      const item = byId.get(leg.itemId);
      if (!item || !Number.isFinite(item.buyPrice) || item.buyPrice <= 0) {
        missing = true;
        break;
      }
      const totalPrice = item.buyPrice * leg.qty;
      inputCost += totalPrice;
      bottleneckVol1h = Math.min(bottleneckVol1h, Math.max(0, item.volume1h));
      evaluatedInputs.push({
        itemId: item.id,
        name: item.name,
        icon: item.icon,
        qty: leg.qty,
        unitPrice: item.buyPrice,
        totalPrice,
        taxTotal: 0,
        netTotal: totalPrice,
        volume1h: item.volume1h,
      });
    }

    if (missing) continue;

    let outputGross = 0;
    let outputTax = 0;
    let outputNet = 0;
    const evaluatedOutputs: EvaluatedArbitrageLeg[] = [];

    for (const leg of recipe.outputs) {
      const item = byId.get(leg.itemId);
      if (!item || !Number.isFinite(item.sellPrice) || item.sellPrice <= 0) {
        missing = true;
        break;
      }
      const taxCalc = calculateGeTax({
        side: 'sell',
        unitPrice: item.sellPrice,
        quantity: leg.qty,
        itemId: item.id,
      });
      outputGross += taxCalc.grossTotal;
      outputTax += taxCalc.taxTotal;
      outputNet += taxCalc.netTotal;
      bottleneckVol1h = Math.min(bottleneckVol1h, Math.max(0, item.volume1h));
      evaluatedOutputs.push({
        itemId: item.id,
        name: item.name,
        icon: item.icon,
        qty: leg.qty,
        unitPrice: item.sellPrice,
        totalPrice: taxCalc.grossTotal,
        taxTotal: taxCalc.taxTotal,
        netTotal: taxCalc.netTotal,
        volume1h: item.volume1h,
      });
    }

    if (missing) continue;

    const netProfit = outputNet - inputCost;
    const roiPct = inputCost > 0 ? (netProfit / inputCost) * 100 : 0;

    results.push({
      recipe,
      inputCost,
      outputGross,
      outputTax,
      outputNet,
      netProfit,
      roiPct,
      bottleneckVol1h: Number.isFinite(bottleneckVol1h) ? bottleneckVol1h : 0,
      inputs: evaluatedInputs,
      outputs: evaluatedOutputs,
    });
  }

  results.sort((a, b) => b.netProfit - a.netProfit);
  return results;
}
