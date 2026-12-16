import { DatabaseSync } from "node:sqlite";
import { mergeRanges, missingFrom } from "./coverage.js";
import { ConfigError, IntegrityError } from "./errors.js";

export const STORE_VERSION = 1;

const SCHEMA = `
CREATE TABLE meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  store_version INTEGER NOT NULL,
  contract_id TEXT NOT NULL,
  network_passphrase TEXT NOT NULL,
  -- The first ledger asked for. Nothing is claimed about ledgers before it.
  first_ledger INTEGER,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE events (
  event_id TEXT PRIMARY KEY,
  ledger INTEGER NOT NULL,
  ledger_closed_at TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  topics_xdr TEXT NOT NULL,
  value_xdr TEXT NOT NULL,
  -- Who supplied it first, and when. Seeing it again changes neither.
  source_endpoint TEXT NOT NULL,
  captured_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE checkpoint (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- Grows by one with every commit: a writer holding an old one is refused.
  seq INTEGER NOT NULL,
  -- The RPC's own cursor, only ever sent back to the RPC that gave it.
  cursor TEXT,
  endpoint TEXT,
  -- Where any RPC can resume. Every ledger before it was read, or is in a gap.
  next_ledger INTEGER NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE scans (
  id INTEGER PRIMARY KEY,
  mode TEXT NOT NULL CHECK (mode IN ('collect', 'replay')),
  endpoint TEXT NOT NULL,
  -- Ledgers read to their end; null when the page stopped inside its first ledger.
  from_ledger INTEGER,
  through_ledger INTEGER,
  pages INTEGER NOT NULL,
  empty_pages INTEGER NOT NULL,
  events_seen INTEGER NOT NULL,
  events_new INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
) STRICT;

CREATE TABLE gaps (
  id INTEGER PRIMARY KEY,
  from_ledger INTEGER NOT NULL,
  through_ledger INTEGER NOT NULL,
  reason TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  detected_at TEXT NOT NULL
) STRICT;
`;

/** The fields that must never differ between two sightings of one event. */
const LEDGER_FIELDS = ["ledger", "ledger_closed_at", "tx_hash", "topics_xdr", "value_xdr"];

/**
 * The collector's durable storage: one SQLite file, for one contract on one
 * network. Everything a page taught us (its events, what it covered, any gap
 * and where to go on from) is written in a single transaction, so a crash
 * leaves either all of it or none of it.
 *
 * @param {{ beforeCommit?: () => void, afterCommit?: () => void }} [hooks]  for the interruption tests
 */
export function openStore(path, { contractId, networkPassphrase }, { hooks = {}, now = () => new Date() } = {}) {
  let db;
  try {
    db = new DatabaseSync(path);
    // FULL: a commit has reached the disk before it returns, so a power cut can't undo it.
    db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;");
  } catch (e) {
    throw new ConfigError(`Can't open ${path}: ${e.message}`);
  }

  const transaction = (work, { hooked = false } = {}) => {
    db.exec("BEGIN IMMEDIATE");
    let result;
    try {
      result = work();
      if (hooked) hooks.beforeCommit?.();
      db.exec("COMMIT");
    } catch (e) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw e;
    }
    if (hooked) hooks.afterCommit?.();
    return result;
  };

  const prepareFile = () => {
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
    if (!exists) {
      db.exec(SCHEMA);
      db.prepare("INSERT INTO meta VALUES (1, ?, ?, ?, NULL, ?)").run(STORE_VERSION, contractId, networkPassphrase, now().toISOString());
      return;
    }
    const meta = db.prepare("SELECT * FROM meta").get();
    if (meta.store_version !== STORE_VERSION) throw new ConfigError(`${path} has storage version ${meta.store_version}; this collector writes ${STORE_VERSION}.`);
    if (meta.contract_id !== contractId || meta.network_passphrase !== networkPassphrase) {
      throw new ConfigError(`${path} holds events of ${meta.contract_id} on "${meta.network_passphrase}". Use another --db for ${contractId}.`);
    }
  };
  try {
    transaction(prepareFile);
  } catch (e) {
    db.close();
    throw e instanceof ConfigError ? e : new ConfigError(`Can't use ${path}: ${e.message}`);
  }

  const insert = db.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING");
  const byId = db.prepare("SELECT * FROM events WHERE event_id = ?");

  /** Adds an event once. The same id with other contents means a reset network or a faulty RPC. */
  function addEvent(ev, endpoint, at) {
    const row = { ...ev, topics_xdr: JSON.stringify(ev.topics_xdr) };
    const { changes } = insert.run(row.event_id, row.ledger, row.ledger_closed_at, row.tx_hash, row.topics_xdr, row.value_xdr, endpoint, at);
    if (Number(changes) === 1) return true;
    const stored = byId.get(row.event_id);
    const differs = LEDGER_FIELDS.filter((f) => stored[f] !== row[f]);
    if (differs.length) {
      throw new IntegrityError(
        `${endpoint} now gives event ${row.event_id} a different ${differs.join(", ")} than ${stored.source_endpoint} did on ${stored.captured_at}. ` +
          "Testnet may have been reset. Nothing was changed; start a new --db.",
      );
    }
    return false;
  }

  /** Records a page's reach. Pages of one run that follow on from each other share a row, so polling doesn't grow the file. */
  function addScan({ mode, run, from, through, seen, added, endpoint }, at) {
    const empty = seen === 0 ? 1 : 0;
    const range = through !== null && through >= from ? [from, through] : [null, null];
    const last = run.scanId ? db.prepare("SELECT * FROM scans WHERE id = ?").get(run.scanId) : null;
    if (last && last.mode === mode && last.endpoint === endpoint && (range[0] === null || last.through_ledger === null || range[0] <= last.through_ledger + 1)) {
      db.prepare(
        `UPDATE scans SET from_ledger = coalesce(from_ledger, ?), through_ledger = coalesce(?, through_ledger), pages = pages + 1,
         empty_pages = empty_pages + ?, events_seen = events_seen + ?, events_new = events_new + ?, ended_at = ? WHERE id = ?`,
      ).run(range[0], range[1], empty, seen, added, at, last.id);
      return last.id;
    }
    return Number(
      db
        .prepare("INSERT INTO scans (mode, endpoint, from_ledger, through_ledger, pages, empty_pages, events_seen, events_new, started_at, ended_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)")
        .run(mode, endpoint, ...range, empty, seen, added, at, at).lastInsertRowid,
    );
  }

  const plain = (row) => (row ? { ...row } : null);
  const covered = () => db.prepare("SELECT from_ledger AS 'from', through_ledger AS through FROM scans WHERE from_ledger IS NOT NULL").all().map(plain);

  return {
    path,
    close: () => db.close(),
    meta: () => plain(db.prepare("SELECT * FROM meta").get()),
    checkpoint: () => plain(db.prepare("SELECT * FROM checkpoint").get()),

    /**
     * Writes one page. `checkpoint` is null for a replay, which fills in history
     * without moving the place collection goes on from.
     *
     * @returns {{ added: number, seq: number }}
     */
    commitPage({ mode, run, endpoint, events, from, through, gap = null, checkpoint = null, expectedSeq = 0 }) {
      const at = now().toISOString();
      const result = transaction(
        () => {
          let seq = expectedSeq;
          if (checkpoint) {
            const current = db.prepare("SELECT seq FROM checkpoint").get()?.seq ?? 0;
            if (current !== expectedSeq) throw new IntegrityError("Another collector is writing to this database. Run one at a time.");
            seq = current + 1;
          }
          let added = 0;
          for (const ev of events) if (addEvent(ev, endpoint, at)) added += 1;
          if (gap) db.prepare("INSERT INTO gaps (from_ledger, through_ledger, reason, endpoint, detected_at) VALUES (?, ?, ?, ?, ?)").run(gap.from, gap.through, gap.reason, endpoint, at);
          const scanId = addScan({ mode, run, from, through, seen: events.length, added, endpoint }, at);
          if (checkpoint) {
            db.prepare("UPDATE meta SET first_ledger = min(coalesce(first_ledger, ?), ?)").run(checkpoint.firstLedger, checkpoint.firstLedger);
            db.prepare(
              `INSERT INTO checkpoint VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
               seq = excluded.seq, cursor = excluded.cursor, endpoint = excluded.endpoint, next_ledger = excluded.next_ledger, updated_at = excluded.updated_at`,
            ).run(seq, checkpoint.cursor, endpoint, checkpoint.nextLedger, at);
          } else if (from !== null) {
            // A replay from before the first run extends what the archive speaks for.
            db.prepare("UPDATE meta SET first_ledger = min(coalesce(first_ledger, ?), ?)").run(run.from, run.from);
          }
          return { added, seq, scanId };
        },
        { hooked: true },
      );
      run.scanId = result.scanId;
      return result;
    },

    /** Every event in ledger order. */
    *events() {
      for (const row of db.prepare("SELECT * FROM events ORDER BY event_id").iterate()) {
        yield { ...row, topics_xdr: JSON.parse(row.topics_xdr) };
      }
    },
    eventCount: () => Number(db.prepare("SELECT count(*) AS n FROM events").get().n),
    scans: () => db.prepare("SELECT * FROM scans ORDER BY id").all().map(plain),
    gapsDetected: () => db.prepare("SELECT * FROM gaps ORDER BY id").all().map(plain),

    /**
     * What this store can speak for: the ledgers asked for, the parts read to
     * their end, and the parts still missing. A gap that a later replay read
     * through is no longer missing.
     */
    coverage() {
      const first = db.prepare("SELECT first_ledger FROM meta").get().first_ledger;
      const segments = mergeRanges(covered());
      if (first === null || segments.length === 0) return { from: first, through: null, segments, missing: [] };
      const through = segments.at(-1).through;
      return { from: first, through, segments, missing: missingFrom({ from: first, through }, segments) };
    },
  };
}
