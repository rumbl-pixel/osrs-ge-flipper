export type FlipTier = 'Prime' | 'Strong' | 'Solid' | 'Thin';

export type ScannerPreset =
  | 'all'
  | 'starter_flips'
  | 'high_margin'
  | 'price_dip'
  | 'dumps_24h'
  | 'bulk_margin'
  | 'high_volume'
  | 'at_24h_lows'
  | 'spikes'
  | 'stable_flips'
  | 'f2p'
  | 'volume_spike'
  | 'oversold_dip'
  | 'momentum_recovery'
  | 'low_volatility'
  | 'volatile'
  | 'top_picks'
  | 'low_vol_margins'
  | 'fresh_movers'
  | 'at_24h_highs'
  | 'overnight'
  | 'high_alch'
  | 'tax_free'
  | 'watchlist';

export type SortField =
  | 'score'
  | 'netMargin'
  | 'roiPct'
  | 'potential4hProfit'
  | 'volume1h'
  | 'change24hPct';

export type MembersFilter = 'all' | 'members' | 'f2p';

export type TimeseriesTimestep = '5m' | '1h' | '6h' | '24h';

export interface MarketItem {
  id: number;
  name: string;
  icon: string;
  members: boolean;
  buyLimit: number | null;
  highAlch: number | null;
  /** Target buy offer price (OSRS Wiki latest `low` = insta-sell price). */
  buyPrice: number;
  /** Target sell offer price (OSRS Wiki latest `high` = insta-buy price). */
  sellPrice: number;
  highTime: number | null;
  lowTime: number | null;
  /** 2% GE sell tax per item, capped at 5,000,000 GP, exempt below 50 GP. */
  tax: number;
  /** Net GP profit per item: sellPrice - tax - buyPrice. */
  netMargin: number;
  /** Net ROI percentage on buyPrice: (netMargin / buyPrice) * 100. */
  roiPct: number;
  volume1h: number;
  volume24h: number;
  avgHigh24h: number | null;
  avgLow24h: number | null;
  change24hGp: number | null;
  change24hPct: number | null;
  /** Estimated max net profit per 4h buy limit (netMargin * buyLimit). */
  potential4hProfit: number | null;
  /** Flip quality score from 0 to 100. */
  score: number;
  tier: FlipTier;
}

export interface MarketSnapshotResponse {
  updatedAt: string;
  totalItems: number;
  items: MarketItem[];
  topGainers: MarketItem[];
  topLosers: MarketItem[];
  topPicks: MarketItem[];
}

export interface TimeseriesPoint {
  timestamp: number;
  avgHighPrice: number | null;
  avgLowPrice: number | null;
  highPriceVolume: number;
  lowPriceVolume: number;
}

export interface TimeseriesResponse {
  itemId: number;
  timestep: TimeseriesTimestep;
  points: TimeseriesPoint[];
}

export type FlipTimeframe = 'active' | '4h' | '8h' | '12h' | 'overnight';

export type RiskProfile = 'safe' | 'balanced' | 'aggressive';

export interface AiSuggestRequest {
  cashStack: number;
  timeframe: FlipTimeframe;
  riskProfile: RiskProfile;
  members: MembersFilter;
  forceRefresh?: boolean;
}

export interface AiFlipSuggestion {
  itemId: number;
  itemName: string;
  icon: string;
  targetBuy: number;
  targetSell: number;
  recommendedQty: number;
  capitalRequired: number;
  taxPerItem: number;
  netMarginPerItem: number;
  estimatedTotalProfit: number;
  roiPct: number;
  timeframe: FlipTimeframe;
  confidence: 'High' | 'Medium' | 'Speculative';
  whyNow: string;
  riskWarning: string;
}

export interface AiSuggestResponse {
  generatedAt: string;
  model: string;
  cached: boolean;
  marketPulse: string;
  suggestions: AiFlipSuggestion[];
}

