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
    console.error(
      'GET /api/market failed:',
      err instanceof Error ? err.message : String(err)
    );
    return NextResponse.json(
      { error: 'Failed to fetch live OSRS market snapshot' },
      { status: 502 }
    );
  }
}
