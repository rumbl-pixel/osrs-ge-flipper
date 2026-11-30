import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { buildWikiSnapshotRows } from '../src/lib/price-snapshot.ts';

const WIKI_API_BASE = 'https://prices.runescape.wiki/api/v1/osrs';
const WIKI_USER_AGENT = 'osrs-ge-flipper-personal/0.1 (scheduled snapshot collector)';
const CHUNK_SIZE = 500;

function loadEnvLocalIfPresent() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

async function fetchWikiJson(endpoint) {
  const res = await fetch(`${WIKI_API_BASE}${endpoint}`, {
    headers: {
      'User-Agent': WIKI_USER_AGENT,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`OSRS Wiki API error ${res.status} on ${endpoint}`);
  }
  return res.json();
}

function chunkArray(items, size = CHUNK_SIZE) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  loadEnvLocalIfPresent();

  const [mapping, latestRes, fiveMinRes, oneHourRes] = await Promise.all([
    fetchWikiJson('/mapping'),
    fetchWikiJson('/latest'),
    fetchWikiJson('/5m'),
    fetchWikiJson('/1h'),
  ]);

  const { capturedAtIso, catalogRows, snapshotRows } = buildWikiSnapshotRows({
    mapping: Array.isArray(mapping) ? mapping : [],
    latest: latestRes?.data ?? {},
    fiveMin: fiveMinRes?.data ?? {},
    oneHour: oneHourRes?.data ?? {},
    capturedAt: new Date(),
  });

  console.log(
    `Built snapshot @ ${capturedAtIso}: ${catalogRows.length} catalog items, ${snapshotRows.length} liquid price_snapshots`
  );

  if (isDryRun) {
    if (snapshotRows.length > 0) {
      console.log('Sample snapshot row:', JSON.stringify(snapshotRows[0]));
    }
    return;
  }

  const supabaseUrl =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      'Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY'
    );
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });

  for (const chunk of chunkArray(catalogRows)) {
    const { error } = await supabase
      .from('item_catalog')
      .upsert(chunk, { onConflict: 'item_id' });
    if (error) {
      throw new Error(`item_catalog upsert failed: ${error.message}`);
    }
  }

  for (const chunk of chunkArray(snapshotRows)) {
    const { error } = await supabase
      .from('price_snapshots')
      .upsert(chunk, { onConflict: 'captured_at,item_id', ignoreDuplicates: true });
    if (error) {
      throw new Error(`price_snapshots upsert failed: ${error.message}`);
    }
  }

  console.log(
    `Saved ${catalogRows.length} item_catalog + ${snapshotRows.length} price_snapshots to Supabase.`
  );
}

main().catch((err) => {
  console.error('Snapshot collector failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
