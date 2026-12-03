import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

function loadEnvLocalIfPresent() {
  const candidates = [
    path.join(process.cwd(), '.env.local'),
    path.join(REPO_ROOT, '.env.local'),
  ];
  const envPath = candidates.find((p) => fs.existsSync(p));
  if (!envPath) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvLocalIfPresent();

const API_URL =
  process.env.SYNC_API_URL?.trim() ||
  'https://osrs-ge-flipper.vercel.app/api/import/flipping-utilities';
const SETTINGS_URL =
  process.env.SYNC_SETTINGS_URL?.trim() ||
  API_URL.replace(/\/api\/import\/flipping-utilities\/?$/, '/api/settings/sync');
const INGEST_TOKEN = process.env.TRADES_INGEST_TOKEN?.trim() || '';
const ENV_ALLOWED_ACCOUNTS = (process.env.SYNC_ALLOWED_ACCOUNTS || 'r umbl')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const DEBOUNCE_MS = 1_500;
const FALLBACK_RESCAN_MS = 15_000;
const SETTINGS_CACHE_MS = 10_000;
const MAX_BATCH_BYTES = 1_800_000; // safely below Vercel's 4.5 MB limit
const MAX_BATCH_OFFERS = 4_000;
const RUN_ONCE = process.argv.includes('--once');

let cachedRemoteSettings = {
  fetchedAt: 0,
  autoSyncEnabled: true,
  allowedAccounts: ENV_ALLOWED_ACCOUNTS,
};
let lastPauseLogged = false;

async function fetchLiveSyncSettings() {
  const now = Date.now();
  if (now - cachedRemoteSettings.fetchedAt < SETTINGS_CACHE_MS) {
    return cachedRemoteSettings;
  }

  try {
    const headers = {};
    if (INGEST_TOKEN) {
      headers.Authorization = `Bearer ${INGEST_TOKEN}`;
    }
    const res = await fetch(SETTINGS_URL, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.settings && typeof json.settings === 'object') {
        cachedRemoteSettings = {
          fetchedAt: now,
          autoSyncEnabled:
            typeof json.settings.autoSyncEnabled === 'boolean'
              ? json.settings.autoSyncEnabled
              : true,
          allowedAccounts: Array.isArray(json.settings.allowedAccounts)
            ? json.settings.allowedAccounts.map((s) => String(s).trim()).filter(Boolean)
            : ENV_ALLOWED_ACCOUNTS,
        };
        return cachedRemoteSettings;
      }
    }
  } catch {
    // Fall back to last known / env settings if offline
  }

  cachedRemoteSettings.fetchedAt = now;
  return cachedRemoteSettings;
}

export function isAccountTradeFile(filename) {
  const lower = filename.toLowerCase();
  if (!lower.endsWith('.json')) return false;
  if (lower === 'accountwide.json') return false;
  if (lower.endsWith('.backup.json')) return false;
  if (lower.endsWith('.special.json')) return false;
  return true;
}

function deriveAccountName(filename) {
  return (
    filename
      .replace(/\.backup\.json$/i, '')
      .replace(/\.json$/i, '')
      .trim() || 'main'
  );
}

function isAccountAllowed(accountName, allowedAccounts) {
  if (!allowedAccounts || allowedAccounts.length === 0) return true;
  const target = accountName.trim().toLowerCase();
  return allowedAccounts.some((acc) => acc.trim().toLowerCase() === target);
}

function getCliDirFlag() {
  const idx = process.argv.indexOf('--dir');
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim();
  }
  const eqArg = process.argv.find((a) => a.startsWith('--dir='));
  return eqArg ? eqArg.slice('--dir='.length).trim() : null;
}

async function isDirectory(dirPath) {
  try {
    const st = await stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function resolveWatchDir() {
  const home = os.homedir();
  const candidates = [
    getCliDirFlag(),
    process.env.FLIPPING_UTILITIES_DIR?.trim(),
    path.join(home, '.runelite', 'plugin-data', 'flipping-utilities'),
    path.join(home, '.runelite', 'flipping'),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (await isDirectory(dir)) {
      return { dir, candidates };
    }
  }
  return { dir: null, candidates };
}

const lastSyncedHash = new Map();
const lastItemHashes = new Map(); // filePath -> Map<itemKey, sha256>
const pendingTimers = new Map();
const inFlightFiles = new Set();

function countItemOffers(item) {
  if (!item || typeof item !== 'object') return 0;
  const sO = item.h && typeof item.h === 'object' ? item.h.sO : null;
  return Array.isArray(sO) ? sO.length : 0;
}

function buildDeltaBatches(filePath, parsedJson) {
  if (
    !parsedJson ||
    typeof parsedJson !== 'object' ||
    Array.isArray(parsedJson) ||
    !Array.isArray(parsedJson.trades)
  ) {
    return { batches: [parsedJson], nextHashes: null };
  }

  const prevHashes = lastItemHashes.get(filePath) ?? new Map();
  const nextHashes = new Map();
  const changedItems = [];

  for (let i = 0; i < parsedJson.trades.length; i += 1) {
    const item = parsedJson.trades[i];
    const serialized = JSON.stringify(item);
    const key =
      item && typeof item === 'object' && typeof item.id === 'number'
        ? `id:${item.id}:${item.fB ?? ''}`
        : `idx:${i}`;
    const h = createHash('sha256').update(serialized).digest('hex');
    nextHashes.set(key, h);
    if (prevHashes.get(key) !== h) {
      changedItems.push({
        item,
        bytes: Buffer.byteLength(serialized, 'utf8'),
        offers: countItemOffers(item),
      });
    }
  }

  if (changedItems.length === 0) {
    return { batches: [], nextHashes };
  }

  const batches = [];
  let currentTrades = [];
  let currentBytes = 0;
  let currentOffers = 0;

  for (const entry of changedItems) {
    const wouldOverflow =
      currentTrades.length > 0 &&
      (currentBytes + entry.bytes > MAX_BATCH_BYTES ||
        currentOffers + entry.offers > MAX_BATCH_OFFERS);

    if (wouldOverflow) {
      batches.push({ trades: currentTrades });
      currentTrades = [];
      currentBytes = 0;
      currentOffers = 0;
    }

    currentTrades.push(entry.item);
    currentBytes += entry.bytes;
    currentOffers += entry.offers;
  }

  if (currentTrades.length > 0) {
    batches.push({ trades: currentTrades });
  }

  return { batches, nextHashes };
}

async function syncFile(filePath, filename) {
  if (!isAccountTradeFile(filename) || inFlightFiles.has(filePath)) {
    return;
  }

  const settings = await fetchLiveSyncSettings();
  if (!settings.autoSyncEnabled) {
    if (!lastPauseLogged) {
      console.log(
        `[${new Date().toLocaleTimeString()}] Auto-sync is paused in Web Settings — waiting for toggle ON.`
      );
      lastPauseLogged = true;
    }
    return;
  }
  lastPauseLogged = false;

  const accountName = deriveAccountName(filename);
  if (!isAccountAllowed(accountName, settings.allowedAccounts)) {
    return;
  }

  inFlightFiles.add(filePath);
  try {
    const rawText = await readFile(filePath, 'utf8');
    if (!rawText.trim()) return;

    const hash = createHash('sha256').update(rawText).digest('hex');
    if (lastSyncedHash.get(filePath) === hash) {
      return;
    }

    let parsedJson;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return;
    }

    const { batches, nextHashes } = buildDeltaBatches(filePath, parsedJson);
    if (batches.length === 0) {
      lastSyncedHash.set(filePath, hash);
      if (nextHashes) lastItemHashes.set(filePath, nextHashes);
      return;
    }

    const headers = { 'Content-Type': 'application/json' };
    if (INGEST_TOKEN) {
      headers.Authorization = `Bearer ${INGEST_TOKEN}`;
    }

    let totalRaw = 0;
    let totalTx = 0;
    let totalMatches = 0;
    let totalReview = 0;

    for (let idx = 0; idx < batches.length; idx += 1) {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ accountName, data: batches[idx] }),
        signal: AbortSignal.timeout(45_000),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.error(
          `[${new Date().toLocaleTimeString()}] Sync error for ${filename} batch ${idx + 1}/${batches.length} (${res.status}):`,
          json.message ?? json.error ?? 'Unknown error'
        );
        return;
      }

      if (json.skipped) {
        console.log(
          `[${new Date().toLocaleTimeString()}] Skipped ${accountName} (${json.reason ?? 'filtered'})`
        );
        return;
      }

      totalRaw += json.rawEventsInserted ?? 0;
      totalTx += json.transactionsCreated ?? 0;
      totalMatches += json.matchesCreated ?? 0;
      totalReview += json.needsReviewCount ?? 0;
    }

    lastSyncedHash.set(filePath, hash);
    if (nextHashes) lastItemHashes.set(filePath, nextHashes);

    const batchTag = batches.length > 1 ? ` [${batches.length} batches]` : '';
    console.log(
      `[${new Date().toLocaleTimeString()}] Synced ${accountName} (${filename})${batchTag}: +${totalRaw} raw, ${totalTx} tx, ${totalMatches} matched, ${totalReview} review`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[${new Date().toLocaleTimeString()}] Waiting for server at ${API_URL} (${msg})`
    );
  } finally {
    inFlightFiles.delete(filePath);
  }
}

function scheduleSync(watchDir, filename) {
  if (!filename || !isAccountTradeFile(filename)) return;
  const fullPath = path.join(watchDir, filename);

  const existing = pendingTimers.get(fullPath);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(() => {
    pendingTimers.delete(fullPath);
    syncFile(fullPath, filename);
  }, DEBOUNCE_MS);
  pendingTimers.set(fullPath, timer);
}

async function scanAll(watchDir) {
  try {
    const entries = await readdir(watchDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && isAccountTradeFile(entry.name)) {
        await syncFile(path.join(watchDir, entry.name), entry.name);
      }
    }
  } catch (err) {
    console.error('Failed to scan directory:', err instanceof Error ? err.message : err);
  }
}

async function main() {
  const { dir, candidates } = await resolveWatchDir();
  if (!dir) {
    console.error('Could not find Flipping Utilities data directory. Checked:');
    for (const c of candidates) {
      console.error(`  - ${c}`);
    }
    console.error('Pass --dir "C:\\path\\to\\flipping-utilities" or set FLIPPING_UTILITIES_DIR.');
    process.exit(1);
  }

  const initialSettings = await fetchLiveSyncSettings();
  console.log(`Watching Flipping Utilities folder: ${dir}`);
  console.log(`Target API: ${API_URL}`);
  console.log(
    `Auto-Sync: ${initialSettings.autoSyncEnabled ? 'ON' : 'PAUSED'} · Allowed accounts: ${
      initialSettings.allowedAccounts.length > 0
        ? initialSettings.allowedAccounts.join(', ')
        : 'All'
    }`
  );

  await scanAll(dir);
  if (RUN_ONCE) {
    return;
  }

  const watcher = fs.watch(dir, (_eventType, filename) => {
    if (typeof filename === 'string') {
      scheduleSync(dir, filename);
    }
  });

  watcher.on('error', (err) => {
    console.error('fs.watch error:', err instanceof Error ? err.message : err);
  });

  const interval = setInterval(() => {
    scanAll(dir);
  }, FALLBACK_RESCAN_MS);

  const shutdown = () => {
    clearInterval(interval);
    for (const t of pendingTimers.values()) clearTimeout(t);
    watcher.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
