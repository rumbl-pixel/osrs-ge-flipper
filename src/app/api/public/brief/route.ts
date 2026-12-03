import { NextRequest, NextResponse } from 'next/server';
import {
  buildPublicMarketBrief,
  formatPublicBriefMarkdown,
  parsePublicScreenerId,
} from '@/lib/ai-chat';
import { checkApiRateLimit, getClientIp } from '@/lib/auth';
import { fetchMarketSnapshot } from '@/lib/wiki-api';

export const runtime = 'nodejs';
export const maxDuration = 30;

const PUBLIC_BRIEF_LIMIT_PER_MIN = 60;
const PUBLIC_BRIEF_WINDOW_MS = 60_000;

function parseCashParam(raw: string | null): { value: number | null; error?: string } {
  if (!raw || !raw.trim()) return { value: null };
  const cleaned = raw.trim().toLowerCase().replace(/,/g, '');
  const match = /^(\d+(?:\.\d+)?)([kmb])?$/.exec(cleaned);
  if (!match) {
    return { value: null, error: 'cash must be a positive GP amount (e.g. 50000000 or 50m)' };
  }
  const base = Number(match[1]);
  const mult =
    match[2] === 'b'
      ? 1_000_000_000
      : match[2] === 'm'
      ? 1_000_000
      : match[2] === 'k'
      ? 1_000
      : 1;
  const gp = Math.floor(base * mult);
  if (!Number.isSafeInteger(gp) || gp <= 0) {
    return { value: null, error: 'cash must be a positive safe integer GP amount' };
  }
  return { value: gp };
}

export async function GET(req: NextRequest) {
  const clientIp = getClientIp(req.headers);
  const rate = checkApiRateLimit('public-brief', clientIp, {
    limit: PUBLIC_BRIEF_LIMIT_PER_MIN,
    windowMs: PUBLIC_BRIEF_WINDOW_MS,
  });

  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Rate limit exceeded (60 req/min). Please retry shortly.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
          'Cache-Control': 'no-store',
        },
      }
    );
  }

  const sp = req.nextUrl.searchParams;
  const formatRaw = (sp.get('format') ?? 'md').trim().toLowerCase();
  if (formatRaw !== 'md' && formatRaw !== 'json') {
    return NextResponse.json(
      { error: 'format must be "md" or "json"' },
      { status: 400 }
    );
  }

  const cashParsed = parseCashParam(sp.get('cash'));
  if (cashParsed.error) {
    return NextResponse.json({ error: cashParsed.error }, { status: 400 });
  }

  const screenerRaw = sp.get('screener');
  const screener = parsePublicScreenerId(screenerRaw);
  if (screenerRaw && screenerRaw.trim() && !screener) {
    return NextResponse.json(
      { error: `Unknown or unsupported screener "${screenerRaw.trim()}"` },
      { status: 400 }
    );
  }

  const limitRaw = sp.get('limit');
  let limit: number | undefined;
  if (limitRaw && limitRaw.trim()) {
    const parsedLimit = Number(limitRaw);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      return NextResponse.json({ error: 'limit must be between 1 and 50' }, { status: 400 });
    }
    limit = Math.max(1, Math.min(50, Math.floor(parsedLimit)));
  }

  const query = sp.get('q')?.trim() || null;

  try {
    const snapshot = await fetchMarketSnapshot();
    const brief = buildPublicMarketBrief(snapshot, {
      cash: cashParsed.value,
      query,
      screener,
      limit,
    });

    const cacheHeaders = {
      'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
    };

    if (formatRaw === 'json') {
      return NextResponse.json(brief, { status: 200, headers: cacheHeaders });
    }

    const markdown = formatPublicBriefMarkdown(brief);
    return new NextResponse(markdown, {
      status: 200,
      headers: {
        ...cacheHeaders,
        'Content-Type': 'text/markdown; charset=utf-8',
      },
    });
  } catch (err) {
    console.error(
      'GET /api/public/brief failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: 'Failed to generate live OSRS market brief' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
