import { ConfigError, IntegrityError, ProviderError } from "./errors.js";
import { END_OF_LEDGER, parseEventId } from "./event-id.js";
import { RequestRefused } from "./rpc.js";

/** An RPC this far behind the checkpoint isn't lagging: the network was reset, or it serves another one. */
export const MAX_LAG_LEDGERS = 1_000;

/**
 * How far a page read. A short or empty page is not the end: RPCs stop after
 * scanning a number of ledgers (10,000 on the public Testnet RPC) whether or
 * not they found anything, and only the cursor says how far they got.
 *
 * @param {object} page  source.page() result
 * @param {{ from: number, cursor: string | null, limit: number }} asked
 * @returns {{ through: number | null, next: number, atTip: boolean }}  `through` is the last ledger read to
 *   its end, null if none was; `next` is the first ledger that may hold unread events
 */
export function progressOf(page, { from, cursor, limit }) {
  if (!page.cursor) {
    throw new ProviderError("The RPC returned no cursor and no events, so there is no telling how far it looked. Use an RPC that returns page cursors.");
  }
  const full = page.events.length >= limit;
  const at = parseEventId(page.cursor);
  // The same cursor again and nothing with it: the RPC has nothing after it. Unless the cursor itself
  // says which ledger it reached and the RPC knows later ones; then the RPC is stuck, not finished.
  const stalled = page.events.length === 0 && page.cursor === cursor && !(at?.index === END_OF_LEDGER && at.ledger < page.latest);
  let through;
  if (stalled) through = page.latest;
  else if (at) through = at.index === END_OF_LEDGER ? at.ledger : at.ledger - 1;
  // A cursor in the RPC's own format: rely only on the events, whose last ledger may not be finished.
  else through = page.events.length > 0 ? page.events.at(-1).ledger - 1 : null;
  if (through !== null) through = Math.min(through, page.latest);
  if (through !== null && through < from) through = null;
  const next = through === null ? from : through + 1;
  return { through, next, atTip: stalled || (!full && next > page.latest) };
}

function assertOrder(page, from) {
  let previous = "";
  for (const ev of page.events) {
    if (ev.event_id <= previous) throw new ProviderError(`The RPC returned events out of order at ${ev.event_id}.`);
    if (ev.ledger < from) throw new ProviderError(`The RPC returned ledger ${ev.ledger}, before the ${from} it was asked for.`);
    previous = ev.event_id;
  }
}

/**
 * Reads pages from `from` until the RPC's latest ledger (or `to`), handing each
 * to `commit` with what it covered. Handles the two ways an RPC loses history
 * under a reader: refusing the request, and silently starting later.
 */
async function* readPages(source, { from, cursor = null, limit, to = Infinity }) {
  let lastRefusal = null;
  for (;;) {
    let page;
    let start = from;
    let gap = null;
    try {
      if (!cursor) {
        const window = await source.window();
        if (from > window.latest) {
          if (from - window.latest > MAX_LAG_LEDGERS) throw behind(source, from, window.latest);
          return;
        }
        // The oldest ledger can leave the window between the two calls, so ask from the one after it.
        if (from < window.oldest) start = Math.min(window.oldest + 1, window.latest);
      }
      page = await source.page(cursor ? { cursor, limit } : { startLedger: start, limit });
      lastRefusal = null;
    } catch (e) {
      // Retention overtook the cursor or the start ledger, or another RPC's cursor means nothing here:
      // ask again by ledger, which measures what was lost. Refused that way too, it is a real error.
      if (!(e instanceof RequestRefused) || lastRefusal === start) throw e;
      lastRefusal = cursor ? null : start;
      cursor = null;
      continue;
    }
    if (page.latest < from - 1 - MAX_LAG_LEDGERS) throw behind(source, from, page.latest);
    // Some RPCs accept a cursor older than they can serve and go on from what they have left.
    if (page.oldest !== null && page.oldest > start && cursor) start = page.oldest;
    if (start > from) gap = { from, through: start - 1, reason: "rpc-retention" };
    assertOrder(page, start);

    const progress = progressOf(page, { from: start, cursor, limit });
    const advanced = progress.next > start || page.events.length > 0 || gap;
    if (!progress.atTip && !advanced && page.cursor === cursor) throw new ProviderError("The RPC returned the same page twice without getting further.");
    const done = progress.atTip || progress.next > to;
    yield { page, start, gap, progress, done };
    if (done) return;
    cursor = page.cursor;
    from = progress.next;
  }
}

const behind = (source, from, latest) =>
  new IntegrityError(
    `${source.endpoint} is at ledger ${latest}, but this database was already read up to ${from - 1}. ` +
      "Testnet may have been reset (start a new --db), or the RPC is far behind.",
  );

/**
 * Reads everything from the checkpoint (or `fromLedger` on the first run) to
 * the RPC's latest ledger, committing page by page. Safe to stop anywhere: the
 * next run goes on from the last commit.
 *
 * @param {{ fromLedger?: number, limit?: number, signal?: AbortSignal, log?: Function }} options
 */
export async function catchUp(store, source, { fromLedger, limit = 100, signal, log = () => {}, run = {} } = {}) {
  const saved = store.checkpoint();
  const summary = { pages: 0, empty_pages: 0, events_seen: 0, events_new: 0, gaps: [], next_ledger: saved?.next_ledger ?? null, interrupted: false };
  let seq = saved?.seq ?? 0;
  let from = saved?.next_ledger;
  // The same --from-ledger on every start is fine: a supervisor restarts with the same arguments.
  if (saved && fromLedger < store.meta().first_ledger) {
    throw new ConfigError(`This database starts at ledger ${store.meta().first_ledger}. To read earlier ledgers, use replay --from-ledger ${fromLedger}.`);
  }
  // With no ledger given, history starts at what the RPC still has, and nothing is claimed before it.
  if (from === undefined) {
    const window = await source.window();
    from = fromLedger ?? window.oldest + 1;
    if (from > window.latest) throw new ConfigError(`Ledger ${from} hasn't closed yet; the latest is ${window.latest}.`);
  }
  const firstLedger = store.meta().first_ledger ?? from;
  // A cursor only means something to the RPC that gave it. Another one starts from the ledger.
  const cursor = saved && saved.endpoint === source.endpoint ? saved.cursor : null;

  for await (const { page, start, gap, progress, done } of readPages(source, { from, cursor, limit })) {
    // Asking again at the tip teaches nothing new, so an idle poller writes nothing.
    if (progress.through === null && page.events.length === 0 && !gap) continue;
    const result = store.commitPage({
      mode: "collect",
      run,
      endpoint: source.endpoint,
      events: page.events,
      from: start,
      through: progress.through,
      gap,
      expectedSeq: seq,
      checkpoint: { cursor: page.cursor, nextLedger: progress.next, firstLedger },
    });
    seq = result.seq;
    count(summary, page, result, gap, progress);
    log({ event: "page", ...describePage(page, start, progress, result), ...(gap ? { gap } : {}) });
    if (signal?.aborted && !done) {
      summary.interrupted = true;
      break;
    }
  }
  return summary;
}

/**
 * Reads a range again without moving the checkpoint. Events already stored are
 * compared, not duplicated; missing ones are added, and a gap the RPC can
 * serve is closed.
 */
export async function replay(store, source, { fromLedger, toLedger, limit = 100, signal, log = () => {} }) {
  if (!Number.isInteger(fromLedger)) throw new ConfigError("replay needs --from-ledger.");
  if (toLedger !== undefined && toLedger < fromLedger) throw new ConfigError("--to-ledger is before --from-ledger.");
  const summary = { pages: 0, empty_pages: 0, events_seen: 0, events_new: 0, gaps: [], next_ledger: fromLedger, interrupted: false };
  const run = { from: fromLedger };
  for await (const { page, start, gap, progress, done } of readPages(source, { from: fromLedger, limit, to: toLedger ?? Infinity })) {
    const within = { ...page, events: page.events.filter((e) => e.ledger <= (toLedger ?? Infinity)) };
    const through = progress.through === null ? null : Math.min(progress.through, toLedger ?? Infinity);
    const result = store.commitPage({ mode: "replay", run, endpoint: source.endpoint, events: within.events, from: start, through, gap });
    count(summary, within, result, gap, progress);
    log({ event: "replay-page", ...describePage(within, start, { ...progress, through }, result), ...(gap ? { gap } : {}) });
    if (signal?.aborted && !done) {
      summary.interrupted = true;
      break;
    }
  }
  return summary;
}

/** The longest wait between attempts while an RPC is down. */
const MAX_BACKOFF_MS = 60_000;

/**
 * Catches up, then looks for new ledgers every `intervalMs` until stopped. An
 * RPC that is down is waited out; a contradiction in the data is not.
 */
export async function poll(store, source, { intervalMs = 5_000, signal, log = () => {}, ...options }) {
  const total = { pages: 0, empty_pages: 0, events_seen: 0, events_new: 0, gaps: [], next_ledger: null, interrupted: false };
  let failures = 0;
  const run = {};
  while (!signal?.aborted) {
    try {
      const s = await catchUp(store, source, { ...options, signal, log, run });
      for (const key of ["pages", "empty_pages", "events_seen", "events_new"]) total[key] += s[key];
      total.gaps.push(...s.gaps);
      total.next_ledger = s.next_ledger;
      failures = 0;
    } catch (e) {
      if (!(e instanceof ProviderError) || e instanceof RequestRefused) throw e;
      failures += 1;
      log({ event: "rpc-unavailable", message: e.message, failures });
    }
    await source.sleep(failures ? Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** failures) : intervalMs);
  }
  return total;
}

function count(summary, page, { added }, gap, progress) {
  summary.pages += 1;
  if (page.events.length === 0) summary.empty_pages += 1;
  summary.events_seen += page.events.length;
  summary.events_new += added;
  if (gap) summary.gaps.push(gap);
  summary.next_ledger = progress.next;
}

const describePage = (page, start, progress, { added }) => ({
  from_ledger: start,
  through_ledger: progress.through,
  latest_ledger: page.latest,
  events: page.events.length,
  new: added,
});
