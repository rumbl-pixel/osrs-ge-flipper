import type { Metadata } from 'next';
import Link from 'next/link';
import {
  buildPublicMarketBrief,
  OSRS_TAX_GROUND_TRUTH,
  type PublicBriefItemRow,
  type PublicMarketBrief,
} from '@/lib/ai-chat';
import { formatGp, getWikiIconUrl } from '@/lib/ge-math';
import { formatOrdinal } from '@/lib/market-readings';
import { fetchMarketSnapshot } from '@/lib/wiki-api';
import type { WikiListId } from '@/lib/wiki-lists';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const metadata: Metadata = {
  title: 'GE Terminal — Live OSRS Market Brief (Bot / Gemini Gem Feed)',
  description:
    'Zero-JS live Old School RuneScape Grand Exchange post-tax flip brief, screeners, Market Today regime, and arbitrage for Gemini Gems and LLMs.',
};

const BOT_PAGE_SCREENERS: readonly WikiListId[] = [
  'top_picks',
  'starter_flips',
  'high_margin',
  'price_dip',
  'dumps_24h',
  'bulk_margin',
];

function ItemBriefTable({ items }: { items: readonly PublicBriefItemRow[] }) {
  if (items.length === 0) {
    return <p className="text-xs text-[var(--muted)]">No items currently match this screener.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
      <table className="w-full border-collapse text-left font-mono text-xs">
        <thead className="bg-[var(--surface)] text-[11px] uppercase tracking-wider text-[var(--muted)]">
          <tr>
            <th className="px-3 py-2">Item</th>
            <th className="px-2 py-2 text-right">ID</th>
            <th className="px-2 py-2 text-right">Buy (GP)</th>
            <th className="px-2 py-2 text-right">Sell (GP)</th>
            <th className="px-2 py-2 text-right">2% Tax</th>
            <th className="px-2 py-2 text-right">Net Margin</th>
            <th className="px-2 py-2 text-right">ROI</th>
            <th className="px-2 py-2 text-right">4h Limit</th>
            <th className="px-2 py-2 text-right">1h Vol</th>
            <th className="px-2 py-2 text-right">24h Vol</th>
            <th className="px-2 py-2 text-right">24h Chg</th>
            <th className="px-2 py-2 text-right">Score</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border-subtle)]">
          {items.map((it) => (
            <tr key={it.id} className="hover:bg-[var(--surface)]/60">
              <td className="px-3 py-1.5 font-sans font-medium text-[var(--text)]">
                <Link href={`/?item=${it.id}`} className="inline-flex items-center gap-1.5 hover:underline">
                  <img
                    src={getWikiIconUrl(it.icon || `${it.name}.png`)}
                    alt=""
                    width={16}
                    height={16}
                    loading="lazy"
                    decoding="async"
                    className="h-4 w-4 shrink-0 object-contain [image-rendering:pixelated]"
                  />
                  <span>{it.name}</span>
                </Link>
              </td>
              <td className="px-2 py-1.5 text-right text-[var(--dim)]">{it.id}</td>
              <td className="px-2 py-1.5 text-right">{it.buyPrice.toLocaleString('en-US')}</td>
              <td className="px-2 py-1.5 text-right">{it.sellPrice.toLocaleString('en-US')}</td>
              <td className="px-2 py-1.5 text-right text-[var(--muted)]">
                {it.tax.toLocaleString('en-US')}
              </td>
              <td className="px-2 py-1.5 text-right text-emerald-400">
                +{it.netMargin.toLocaleString('en-US')}
              </td>
              <td className="px-2 py-1.5 text-right">{it.roiPct.toFixed(2)}%</td>
              <td className="px-2 py-1.5 text-right text-[var(--muted)]">
                {it.buyLimit !== null ? it.buyLimit.toLocaleString('en-US') : '—'}
              </td>
              <td className="px-2 py-1.5 text-right">{it.volume1h.toLocaleString('en-US')}</td>
              <td className="px-2 py-1.5 text-right text-[var(--muted)]">
                {it.volume24h.toLocaleString('en-US')}
              </td>
              <td className="px-2 py-1.5 text-right">
                {it.change24hPct !== null
                  ? `${it.change24hPct >= 0 ? '+' : ''}${it.change24hPct.toFixed(1)}%`
                  : '—'}
              </td>
              <td className="px-2 py-1.5 text-right font-semibold">
                {it.score} ({it.tier})
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function BotMarketBriefPage() {
  let brief: PublicMarketBrief | null = null;
  let loadError: string | null = null;

  try {
    const snapshot = await fetchMarketSnapshot();
    brief = buildPublicMarketBrief(snapshot, {
      limit: 25,
      screenerIds: BOT_PAGE_SCREENERS,
    });
  } catch (err) {
    loadError = err instanceof Error ? err.message : 'Unable to reach OSRS Wiki Prices API';
  }

  return (
    <main className="mx-auto max-w-6xl space-y-8 px-4 py-8 text-[var(--text)]">
      <header className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/80 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-mono text-lg font-bold tracking-wide text-[var(--text)]">
              OSRS GE TERMINAL — LIVE MARKET BRIEF (BOT / GEM FEED)
            </h1>
            <p className="mt-1 text-xs text-[var(--muted)]">
              Zero-JS, read-only OSRS Grand Exchange post-tax flip data for Gemini Gems and AI
              assistants. Contains zero personal account or ledger data.
            </p>
          </div>
          <Link
            href="/"
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 font-mono text-xs text-[var(--text)] hover:border-[var(--accent)]"
          >
            Open Interactive Terminal →
          </Link>
        </div>

        <p className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-3 py-2 font-mono text-[11px] text-[var(--muted)]">
          {OSRS_TAX_GROUND_TRUTH}
        </p>

        <nav className="flex flex-wrap gap-2 font-mono text-[11px]">
          <a
            href="/api/public/brief?format=md"
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--accent)] hover:underline"
          >
            Markdown Feed (/api/public/brief?format=md)
          </a>
          <a
            href="/api/public/brief?format=json"
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--accent)] hover:underline"
          >
            JSON Feed (/api/public/brief?format=json)
          </a>
          <a
            href="/api/public/brief?format=json&cash=50000000&q=fang"
            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--accent)] hover:underline"
          >
            Example Filtered Lookup (50M + &quot;fang&quot;)
          </a>
        </nav>
      </header>

      {loadError || !brief ? (
        <section className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200">
          Could not fetch live OSRS Wiki market snapshot right now ({loadError ?? 'unknown error'}).
          Refresh to retry.
        </section>
      ) : (
        <>
          <section className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)]/60 p-5">
            <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--gold)]">
              Market Today — {brief.marketToday.regime} (
              {brief.marketToday.deltaVsUsualPct >= 0 ? '+' : ''}
              {brief.marketToday.deltaVsUsualPct}% vs usual ·{' '}
              {formatOrdinal(brief.marketToday.percentile14d)} percentile)
            </h2>
            <p className="text-sm text-[var(--text)]">{brief.marketToday.summary}</p>
            <div className="flex flex-wrap gap-4 pt-1 font-mono text-xs text-[var(--muted)]">
              <span>
                Snapshot: <strong className="text-[var(--text)]">{brief.snapshotUpdatedAt}</strong>
              </span>
              <span>
                Tracked Items:{' '}
                <strong className="text-[var(--text)]">
                  {brief.totalTradeableItems.toLocaleString('en-US')}
                </strong>
              </span>
              <span>
                Top-25 1-Cycle Profit:{' '}
                <strong className="text-emerald-400">
                  {formatGp(brief.marketToday.top25CycleProfit)} GP
                </strong>{' '}
                (usual {formatGp(brief.marketToday.usualCycleProfit)} GP)
              </span>
              <span>
                Typical ROI:{' '}
                <strong className="text-[var(--text)]">
                  {brief.marketToday.typicalRoiPct.toFixed(2)}%
                </strong>
              </span>
            </div>
          </section>

          {brief.screeners.map((section, idx) => (
            <section key={section.id} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--text)]">
                  {idx === 0 ? 'Top 25 Flips (Top Picks)' : section.label}{' '}
                  <span className="text-xs font-normal text-[var(--muted)]">
                    ({section.totalMatching.toLocaleString('en-US')} matching · showing{' '}
                    {idx === 0 ? section.items.length : Math.min(10, section.items.length)})
                  </span>
                </h2>
                <a
                  href={`/api/public/brief?format=md&screener=${section.id}&limit=25`}
                  className="font-mono text-[11px] text-[var(--accent)] hover:underline"
                >
                  Raw MD →
                </a>
              </div>
              <p className="text-xs text-[var(--muted)]">{section.description}</p>
              <ItemBriefTable items={idx === 0 ? section.items : section.items.slice(0, 10)} />
            </section>
          ))}

          <section className="space-y-2">
            <h2 className="font-mono text-sm font-bold uppercase tracking-wider text-[var(--text)]">
              Top Post-Tax Arbitrage &amp; Conversions ({brief.topArbitrage.length})
            </h2>
            {brief.topArbitrage.length === 0 ? (
              <p className="text-xs text-[var(--muted)]">
                No positive-profit arbitrage recipes right now.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                <table className="w-full border-collapse text-left font-mono text-xs">
                  <thead className="bg-[var(--surface)] text-[11px] uppercase tracking-wider text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2">Recipe</th>
                      <th className="px-2 py-2">Category</th>
                      <th className="px-2 py-2 text-right">Input Cost</th>
                      <th className="px-2 py-2 text-right">Output Net</th>
                      <th className="px-2 py-2 text-right">Tax</th>
                      <th className="px-2 py-2 text-right">Net Profit</th>
                      <th className="px-2 py-2 text-right">ROI</th>
                      <th className="px-2 py-2 text-right">1h Bottleneck Vol</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {brief.topArbitrage.map((arb) => (
                      <tr key={arb.id}>
                        <td className="px-3 py-1.5 font-sans font-medium text-[var(--text)]">
                          {arb.name}
                        </td>
                        <td className="px-2 py-1.5 text-[var(--muted)]">{arb.category}</td>
                        <td className="px-2 py-1.5 text-right">
                          {arb.inputCost.toLocaleString('en-US')}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {arb.outputNet.toLocaleString('en-US')}
                        </td>
                        <td className="px-2 py-1.5 text-right text-[var(--muted)]">
                          {arb.outputTax.toLocaleString('en-US')}
                        </td>
                        <td className="px-2 py-1.5 text-right text-emerald-400">
                          +{arb.netProfit.toLocaleString('en-US')}
                        </td>
                        <td className="px-2 py-1.5 text-right">{arb.roiPct.toFixed(2)}%</td>
                        <td className="px-2 py-1.5 text-right">
                          {arb.bottleneckVol1h.toLocaleString('en-US')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
