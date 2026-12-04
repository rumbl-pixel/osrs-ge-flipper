#!/usr/bin/env node
/**
 * GE Terminal - RuneLite Exchange Logger watcher
 *
 * Tails the Plugin Hub "Exchange Logger" output on the PC where RuneLite runs
 * and pushes incremental fills to GE Terminal via POST /api/trades.
 *
 *   npm.cmd run watch:exchange
 *
 * Why a watcher instead of reading files in the browser:
 *  - the browser cannot read arbitrary local files without a picker each time;
 *  - iOS Safari cannot reach 127.0.0.1 from the HTTPS site at all.
 * The watcher runs on the gaming PC and pushes over HTTPS, so the iPad sees
 * fills within seconds.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  detectExchangeLoggerFormat,
  parseExchangeLoggerText,
} from '../src/lib/exchange-logger-parser.ts';
import { reduceExchangeLoggerSnapshots } from '../src/lib/exchange-logger-reducer.ts';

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

function flagValue(name) {
  const eq = process.argv.find((arg) => arg.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1).trim();
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('-')) {
    const value = process.argv[idx + 1].trim();
    if (value) return value;
  }
  return null;
}

const ONCE = process.argv.includes('--once');
const DRY_RUN = process.argv.includes('--dry-run');
const VERBOSE = process.argv.includes('--verbose');

const API_URL = resolveApiUrl();
const INGEST_TOKEN = process.env.TRADES_INGEST_TOKEN?.trim() || '';
const DEFAULT_ACCOUNT = (
  flagValue('--account') ||
  process.env.EXCHANGE_LOGGER_ACCOUNT?.trim() ||
  (process.env.SYNC_ALLOWED_ACCOUNTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)[0] ||
  'main'
).trim();
const ALLOWED_ACCOUNTS = (process.env.SYNC_ALLOWED_ACCOUNTS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const WATCH_DIR = (
  flagValue('--dir') ||
  process.env.EXCHANGE_LOGGER_DIR?.trim() ||
  path.join(os.homedir(), '.runelite', 'exchange-logger')
).trim();

const STATE_PATH = (
  process.env.EXCHANGE_LOGGER_STATE?.trim() ||
  path.join(REPO_ROOT, '.ge-terminal', 'exchange-logger-state.json')
).trim();

const POLL_MS = Math.max(1000, Number(process.env.EXCHANGE_LOGGER_POLL_MS) || 2000);
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;
const BATCH_SIZE = 200;
const TZ_OFFSET_MINUTES = -new Date().getTimezoneOffset();

function resolveApiUrl() {
  const explicit = process.env.EXCHANGE_API_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');

  const syncUrl = process.env.SYNC_API_URL?.trim();
  if (syncUrl) {
    try {
      return `${new URL(syncUrl).origin}/api/trades`;
    } catch {
      // fall through to the default
    }
  }
  return 'https://osrs-ge-flipper.vercel.app/api/trades';
}

function marketUrl() {
  try {
    return `${new URL(API_URL).origin}/api/market`;
  } catch {
    return 'https://osrs-ge-flipper.vercel.app/api/market';
  }
}

function log(message) {
  console.log(`[exchange] ${message}`);
}

function logVerbose(message) {
  if (VERBOSE) console.log(`[exchange] ${message}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Persisted state: byte offsets per file + latest slot state per account
// ---------------------------------------------------------------------------

function emptyState() {
  return { version: 1, files: {}, accounts: {} };
}

async function loadState() {
  try {
    const raw = await fsp.readFile(STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return emptyState();
    return {
      version: 1,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
      accounts:
        parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
    };
  } catch {
    return emptyState();
  }
}

async function saveState(state) {
  await fsp.mkdir(path.dirname(STATE_PATH), { recursive: true });
  const tmp = `${STATE_PATH}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(state, null, 2), 'utf8');
  await fsp.rename(tmp, STATE_PATH);
}

// ---------------------------------------------------------------------------
// Item names for older CSV logs that predate the itemName column
// ---------------------------------------------------------------------------

let nameMapPromise = null;

function getNameMap() {
  if (!nameMapPromise) {
    nameMapPromise = (async () => {
      try {
        const res = await fetch(marketUrl(), { headers: { Accept: 'application/json' } });
        if (!res.ok) return null;
        const json = await res.json();
        const items = Array.isArray(json?.items) ? json.items : [];
        return new Map(items.map((item) => [item.id, item.name]));
      } catch {
        return null;
      }
    })();
  }
  return nameMapPromise;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

async function listLogFiles() {
  let entries;
  try {
    entries = await fsp.readdir(WATCH_DIR, { withFileTypes: true });
  } catch {
    return null;
  }

  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/^exchange.*\.(log|csv|json)$/i.test(entry.name)) continue;
    const fullPath = path.join(WATCH_DIR, entry.name);
    try {
      const stats = await fsp.stat(fullPath);
      files.push({ path: fullPath, name: entry.name, size: stats.size, mtimeMs: stats.mtimeMs });
    } catch {
      // file disappeared between readdir and stat
    }
  }
  files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  return files;
}

function accountFromFilename(filename) {
  const base = filename.replace(/\.(log|csv|json)$/i, '');
  const match = /^exchange_(.+)$/i.exec(base);
  if (!match) return DEFAULT_ACCOUNT;

  // Drop the daily-rotation suffix: exchange_<Name>_2026-08-24.log
  let raw = match[1].replace(/_\d{4}-\d{2}-\d{2}$/i, '').trim();
  // A shared, rotated file is exchange_2026-08-24.log - not an account name.
  if (!raw || /^\d{4}-\d{2}-\d{2}$/.test(raw)) return DEFAULT_ACCOUNT;

  raw = raw.replace(/_+/g, ' ');
  // Prefer the canonical RSN from the configured allow-list when it matches.
  const canonical = ALLOWED_ACCOUNTS.find(
    (account) => account.toLowerCase() === raw.toLowerCase()
  );
  return canonical ?? raw;
}

async function readChunk(filePath, offset, size) {
  const length = Math.min(Math.max(size - offset, 0), MAX_CHUNK_BYTES);
  if (length <= 0) return null;
  const handle = await fsp.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return bytesRead > 0 ? buffer.subarray(0, bytesRead) : null;
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// Posting
// ---------------------------------------------------------------------------

function toTradePayload(delta) {
  return {
    source: 'exchange_logger',
    accountName: delta.accountName,
    timestamp: delta.occurredAt,
    state: delta.ledgerState,
    slot: delta.slot,
    itemId: delta.itemId,
    itemName: delta.itemName,
    filledQty: delta.quantity,
    spent: delta.grossTotal,
    price: delta.offerPrice,
    tax: delta.taxTotal,
    ...(delta.totalOfferQty !== null ? { totalQty: delta.totalOfferQty } : {}),
  };
}

async function postTrades(payloads) {
  if (DRY_RUN) {
    logVerbose(`dry-run: would post ${payloads.length} fill(s)`);
    return { inserted: 0, duplicates: 0, ignored: 0 };
  }
  if (!INGEST_TOKEN) {
    throw new Error(
      'TRADES_INGEST_TOKEN is not set. Add it to .env.local (see .env.example).'
    );
  }

  let totals = { inserted: 0, duplicates: 0, ignored: 0 };
  for (let i = 0; i < payloads.length; i += BATCH_SIZE) {
    const batch = payloads.slice(i, i + BATCH_SIZE);
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INGEST_TOKEN}`,
      },
      body: JSON.stringify({ trades: batch }),
    });

    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }

    if (!res.ok) {
      const message =
        json?.message || json?.error || `HTTP ${res.status} from ${API_URL}`;
      throw new Error(message);
    }

    totals = {
      inserted: totals.inserted + (json?.inserted ?? 0),
      duplicates: totals.duplicates + (json?.duplicates ?? 0),
      ignored: totals.ignored + (json?.ignored ?? 0),
    };
  }
  return totals;
}

// ---------------------------------------------------------------------------
// Main processing
// ---------------------------------------------------------------------------

async function processFile(state, file) {
  const cursor = state.files[file.path];
  let offset = cursor && Number.isSafeInteger(cursor.offset) ? cursor.offset : 0;
  if (offset > file.size) offset = 0; // truncated or rewritten
  if (offset === file.size) return;

  const buffer = await readChunk(file.path, offset, file.size);
  if (!buffer) return;

  // Only consume complete lines; leave a trailing partial line for next tick.
  const lastNewline = buffer.lastIndexOf(0x0a);
  if (lastNewline === -1) return;
  const consumedBytes = lastNewline + 1;
  const text = buffer
    .subarray(0, consumedBytes)
    .toString('utf8')
    .replace(/^\uFEFF/, '');

  const format = detectExchangeLoggerFormat(file.name, text);
  const parsed = parseExchangeLoggerText(text, { format, filename: file.name });
  if (parsed.warnings.length > 0) {
    for (const warning of parsed.warnings.slice(0, 3)) {
      log(`parse warning ${file.name}:${warning.lineNumber}: ${warning.reason}`);
    }
  }
  if (parsed.snapshots.length === 0) {
    // Nothing parseable - advance so corrupt/irrelevant bytes do not block the tail.
    state.files[file.path] = {
      offset: offset + consumedBytes,
      mtimeMs: file.mtimeMs,
      size: file.size,
    };
    if (!DRY_RUN) await saveState(state);
    return;
  }

  const account = accountFromFilename(file.name);
  const currentAccount = state.accounts[account] ?? { slots: {} };

  if (parsed.snapshots.some((snapshot) => !snapshot.itemName && snapshot.itemId > 0)) {
    const names = await getNameMap();
    if (names) {
      for (const snapshot of parsed.snapshots) {
        if (!snapshot.itemName && snapshot.itemId > 0) {
          snapshot.itemName = names.get(snapshot.itemId) ?? '';
        }
      }
    }
  }

  const reduced = reduceExchangeLoggerSnapshots(parsed.snapshots, {
    accountName: account,
    tzOffsetMinutes: TZ_OFFSET_MINUTES,
    initialState: currentAccount.slots,
  });

  for (const warning of reduced.warnings.slice(0, 3)) {
    log(`reduce warning ${file.name}: ${warning}`);
  }

  const payloads = reduced.deltas
    .filter((delta) => delta.itemName && delta.quantity > 0)
    .map(toTradePayload);

  if (payloads.length > 0) {
    if (DRY_RUN) {
      log(`dry-run: ${account} would post ${payloads.length} fill(s) from ${file.name}`);
    } else {
      const summary = await postTrades(payloads);
      log(
        `${account}: +${summary.inserted} fill(s), ${summary.duplicates} duplicate(s)` +
          `${summary.ignored ? `, ${summary.ignored} ignored` : ''} (${file.name})`
      );
    }
  } else {
    logVerbose(`${account}: no fills in ${file.name} (${parsed.snapshots.length} state line(s))`);
  }

  // Only advance after a successful post (or a dry run) so failures retry.
  state.files[file.path] = {
    offset: offset + consumedBytes,
    mtimeMs: file.mtimeMs,
    size: file.size,
  };
  state.accounts[account] = { slots: reduced.slots };
  if (!DRY_RUN) await saveState(state);
}

async function tick(state) {
  const files = await listLogFiles();
  if (files === null) {
    log(
      `Folder not found: ${WATCH_DIR}\n` +
        '  Install "Exchange Logger" from the RuneLite Plugin Hub and enable it,\n' +
        '  or pass --dir="C:\\path\\to\\.runelite\\exchange-logger".'
    );
    return false;
  }
  if (files.length === 0) {
    logVerbose(`Waiting for exchange logs in ${WATCH_DIR}`);
    return true;
  }
  for (const file of files) {
    await processFile(state, file);
  }
  return true;
}

async function main() {
  log(`Watching ${WATCH_DIR}`);
  log(`Posting fills to ${API_URL}`);
  log(
    `Fallback account: ${DEFAULT_ACCOUNT} | timezone offset: ${TZ_OFFSET_MINUTES} min | ` +
      `dry-run: ${DRY_RUN ? 'yes' : 'no'}`
  );
  if (!INGEST_TOKEN && !DRY_RUN) {
    log('WARNING: TRADES_INGEST_TOKEN is empty. Posts will fail until it is set.');
  }

  const state = await loadState();

  if (ONCE) {
    await tick(state);
    return;
  }

  let running = true;
  const stop = () => {
    running = false;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (running) {
    try {
      await tick(state);
    } catch (err) {
      log(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!running) break;
    await sleep(POLL_MS);
  }
  log('Stopped.');
}

main().catch((err) => {
  console.error(`[exchange] fatal: ${err instanceof Error ? err.stack : err}`);
  process.exitCode = 1;
});
