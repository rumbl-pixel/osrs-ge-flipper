import { NextResponse } from 'next/server';
import { fetchMarketSnapshot } from '@/lib/wiki-api';

export async function GET() {
  try {
    const snapshot = await fetchMarketSnapshot();
    return NextResponse.json(snapshot, {
      status: 200,
      headers: {
        'Cache-Control': 's-maxage=30, stale-while-revalidate=60',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch market snapshot';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
