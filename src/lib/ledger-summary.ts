export interface LedgerMatchItem {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  buyTransactionId: string | null;
  sellTransactionId: string;
  quantity: number;
  buyCostTotal: number | null;
  sellGrossTotal: number;
  taxTotal: number;
  sellNetTotal: number;
  netProfit: number | null;
  status: 'matched' | 'needs_review' | 'confirmed' | 'ignored';
  reviewReason: string | null;
  openedAt: string | null;
  closedAt: string;
  resolvedAt: string | null;
}

export interface LedgerOpenBuyItem {
  id: string;
  accountName: string;
  itemId: number;
  itemName: string;
  quantity: number;
  remainingQty: number;
  unitPrice: number;
  netTotal: number;
  occurredAt: string;
}

export interface AccountLedgerSummary {
  accountName: string;
  realizedProfit: number;
  totalBuyCost: number;
  totalSellNet: number;
  totalTaxPaid: number;
  profitMarginPct: number;
  matchedFlipsCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  needsReviewCount: number;
  ignoredCount: number;
}

export interface BookkeepingMatchesResponse {
  configured: boolean;
  selectedAccount: string;
  accounts: string[];
  totalSummary: AccountLedgerSummary;
  accountSummaries: AccountLedgerSummary[];
  summary: AccountLedgerSummary;
  needsReview: LedgerMatchItem[];
  completedMatches: LedgerMatchItem[];
  openBuys: LedgerOpenBuyItem[];
  error?: string;
}

export function createEmptyAccountSummary(accountName: string): AccountLedgerSummary {
  return {
    accountName,
    realizedProfit: 0,
    totalBuyCost: 0,
    totalSellNet: 0,
    totalTaxPaid: 0,
    profitMarginPct: 0,
    matchedFlipsCount: 0,
    winCount: 0,
    lossCount: 0,
    winRatePct: 0,
    needsReviewCount: 0,
    ignoredCount: 0,
  };
}

export function calculateFlipMarginPct(
  netProfit: number | null | undefined,
  buyCostTotal: number | null | undefined
): number | null {
  if (
    netProfit === null ||
    netProfit === undefined ||
    buyCostTotal === null ||
    buyCostTotal === undefined ||
    !Number.isFinite(netProfit) ||
    !Number.isFinite(buyCostTotal) ||
    buyCostTotal <= 0
  ) {
    return null;
  }
  return (netProfit / buyCostTotal) * 100;
}

function summarizeMatchesForAccount(
  accountName: string,
  matches: LedgerMatchItem[]
): AccountLedgerSummary {
  let realizedProfit = 0;
  let totalBuyCost = 0;
  let totalSellNet = 0;
  let totalTaxPaid = 0;
  let matchedFlipsCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let needsReviewCount = 0;
  let ignoredCount = 0;

  for (const m of matches) {
    if (m.status === 'matched' || m.status === 'confirmed') {
      const profit = m.netProfit ?? 0;
      realizedProfit += profit;
      totalBuyCost += m.buyCostTotal ?? 0;
      totalSellNet += m.sellNetTotal;
      totalTaxPaid += m.taxTotal;
      matchedFlipsCount += 1;
      if (profit > 0) {
        winCount += 1;
      } else if (profit < 0) {
        lossCount += 1;
      }
    } else if (m.status === 'needs_review') {
      needsReviewCount += 1;
    } else if (m.status === 'ignored') {
      ignoredCount += 1;
    }
  }

  const profitMarginPct = totalBuyCost > 0 ? (realizedProfit / totalBuyCost) * 100 : 0;
  const winRatePct = matchedFlipsCount > 0 ? (winCount / matchedFlipsCount) * 100 : 0;

  return {
    accountName,
    realizedProfit,
    totalBuyCost,
    totalSellNet,
    totalTaxPaid,
    profitMarginPct,
    matchedFlipsCount,
    winCount,
    lossCount,
    winRatePct,
    needsReviewCount,
    ignoredCount,
  };
}

function sortAccountNames(names: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const raw of names) {
    const trimmed = raw.trim();
    if (trimmed) unique.add(trimmed);
  }
  return Array.from(unique).sort((a, b) => {
    const lowerDiff = a.toLowerCase().localeCompare(b.toLowerCase(), 'en');
    if (lowerDiff !== 0) return lowerDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function computeLedgerSummaries(
  allMatches: LedgerMatchItem[],
  accountNames: Iterable<string> = []
): {
  totalSummary: AccountLedgerSummary;
  accountSummaries: AccountLedgerSummary[];
} {
  const byAccount = new Map<string, LedgerMatchItem[]>();
  const discoveredNames: string[] = [];

  for (const name of accountNames) {
    discoveredNames.push(name);
  }

  for (const match of allMatches) {
    discoveredNames.push(match.accountName);
    const list = byAccount.get(match.accountName);
    if (list) {
      list.push(match);
    } else {
      byAccount.set(match.accountName, [match]);
    }
  }

  const sortedAccounts = sortAccountNames(discoveredNames);
  const accountSummaries = sortedAccounts.map((accountName) =>
    summarizeMatchesForAccount(accountName, byAccount.get(accountName) ?? [])
  );
  const totalSummary = summarizeMatchesForAccount('ALL', allMatches);

  return {
    totalSummary,
    accountSummaries,
  };
}

export function buildBookkeepingMatchesResponse(params: {
  allMatches: LedgerMatchItem[];
  allOpenBuys: LedgerOpenBuyItem[];
  requestedAccount?: string | null;
}): BookkeepingMatchesResponse {
  const { allMatches, allOpenBuys, requestedAccount } = params;
  const trimmedAccount = requestedAccount?.trim();
  const filterAccount = trimmedAccount && trimmedAccount !== 'all' ? trimmedAccount : null;

  const accountNames = sortAccountNames([
    ...allMatches.map((m) => m.accountName),
    ...allOpenBuys.map((b) => b.accountName),
  ]);

  const { totalSummary, accountSummaries } = computeLedgerSummaries(allMatches, accountNames);

  const selectedAccount = filterAccount ?? 'all';
  const summary = filterAccount
    ? (accountSummaries.find((s) => s.accountName === filterAccount) ??
      createEmptyAccountSummary(filterAccount))
    : totalSummary;

  const scopedMatches = filterAccount
    ? allMatches.filter((m) => m.accountName === filterAccount)
    : allMatches;

  const needsReview = scopedMatches.filter((m) => m.status === 'needs_review');
  const completedMatches = scopedMatches.filter(
    (m) => m.status === 'matched' || m.status === 'confirmed'
  );
  const openBuys = filterAccount
    ? allOpenBuys.filter((b) => b.accountName === filterAccount)
    : allOpenBuys;

  return {
    configured: true,
    selectedAccount,
    accounts: accountNames,
    totalSummary,
    accountSummaries,
    summary,
    needsReview,
    completedMatches,
    openBuys,
  };
}
