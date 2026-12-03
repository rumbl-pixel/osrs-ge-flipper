import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
  'http://localhost:3000/api/import/flipping-utilities';
const INGEST_TOKEN = process.env.TRADES_INGEST_TOKEN?.trim() || '';
const DEBOUNCE_MS = 2_000;
const FALLBACK_RESCAN_MS = 15_000;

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
const pendingTimers = new Map();
const inFlightFiles = new Set();

async function syncFile(filePath, filename) {
  if (!isAccountTradeFile(filename) || inFlightFiles.has(filePath)) {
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
      // Transient partial write from Java; next debounce/rescan will catch it
      return;
    }

    const accountName = deriveAccountName(filename);
    const headers = { 'Content-Type': 'application/json' };
    if (INGEST_TOKEN) {
      headers.Authorization = `Bearer ${INGEST_TOKEN}`;
    }
    const res = await fetch(API_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ accountName, data: parsedJson }),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(
        `[${new Date().toLocaleTimeString()}] Sync error for ${filename} (${res.status}):`,
        json.message ?? json.error ?? 'Unknown error'
      );
      return;
    }

    lastSyncedHash.set(filePath, hash);
    console.log(
      `[${new Date().toLocaleTimeString()}] Synced ${accountName} (${filename}): +${json.rawEventsInserted ?? 0} raw, ${json.transactionsCreated ?? 0} tx, ${json.matchesCreated ?? 0} matched, ${json.needsReviewCount ?? 0} review`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(
      `[${new Date().toLocaleTimeString()}] Waiting for Next.js server at ${API_URL} (${msg})`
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

  console.log(`Watching Flipping Utilities folder: ${dir}`);
  console.log(`Target API: ${API_URL}`);

  await scanAll(dir);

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
