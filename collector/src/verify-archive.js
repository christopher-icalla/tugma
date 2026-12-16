import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_FORMAT, ARCHIVE_FORMAT_VERSION, describeEvents, describeSources, FILES } from "./archive.js";
import { canonicalJson } from "./canonical.js";
import { ledgersIn, mergeRanges, missingFrom } from "./coverage.js";
import { toRecord } from "./record.js";

const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const ranges = (list) => list.map((r) => ({ from: r.from_ledger, through: r.through_ledger }));

/**
 * Checks an archive offline, trusting none of its claims: every record is
 * rebuilt from its own XDR, and every total, hash and coverage figure in the
 * manifest is worked out again.
 *
 * This shows the archive is whole and says the same thing throughout. That the
 * events are the ledger's is shown by collecting the same ledgers yourself and
 * comparing `content_sha256`, while an RPC still has them.
 *
 * @returns {{ ok: boolean, checks: { name: string, ok: boolean, detail: string }[], manifest: object | null }}
 */
export function verifyArchive(dir) {
  const checks = [];
  const check = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
    return Boolean(ok);
  };
  const finish = (manifest = null) => ({ ok: checks.every((c) => c.ok), checks, manifest });

  let manifest;
  let jsonl;
  try {
    manifest = JSON.parse(readFileSync(join(dir, FILES.manifest), "utf8"));
    jsonl = readFileSync(join(dir, FILES.events), "utf8");
  } catch (e) {
    check("Files", false, e.message);
    return finish();
  }
  if (!check("Format", manifest.format === ARCHIVE_FORMAT && manifest.format_version === ARCHIVE_FORMAT_VERSION, `expected ${ARCHIVE_FORMAT} v${ARCHIVE_FORMAT_VERSION}`)) return finish(manifest);

  let records;
  try {
    const lines = jsonl.split("\n");
    if (lines.pop() !== "") throw new Error("the last line is cut off");
    records = lines.map((line, i) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`line ${i + 1} is not JSON`);
      }
    });
  } catch (e) {
    check("Event lines", false, e.message);
    return finish(manifest);
  }

  let problem = null;
  let previous = "";
  const ids = { contractId: manifest.contract_id, networkPassphrase: manifest.network_passphrase };
  for (const [i, r] of records.entries()) {
    try {
      const rebuilt = toRecord({ event_id: r.event_id, ledger: r.ledger, ledger_closed_at: r.ledger_closed_at, tx_hash: r.transaction.hash, ...r.raw, ...r.provenance }, ids);
      if (!same(r, rebuilt)) problem = `line ${i + 1} (${r.event_id}) doesn't say what its own XDR and id say`;
      else if (Number(BigInt(r.event_id.split("-")[0]) >> 32n) !== r.ledger) problem = `line ${i + 1} (${r.event_id}) names ledger ${r.ledger}, but its id is from another`;
      else if (r.event_id <= previous) problem = `line ${i + 1} (${r.event_id}) is repeated or out of order`;
      previous = r.event_id;
    } catch (e) {
      problem = `line ${i + 1}: ${e.message}`;
    }
    if (problem) break;
  }
  if (!check("Records", !problem, problem ?? `${records.length} events, each rebuilt from its XDR, in ledger order, none twice`)) return finish(manifest);

  const events = describeEvents(records, jsonl);
  const wrong = Object.keys({ ...events, ...manifest.events }).filter((k) => !same(events[k] ?? null, manifest.events?.[k] ?? null));
  check("Manifest totals", wrong.length === 0, wrong.length ? `the manifest is wrong about: ${wrong.join(", ")}` : `SHA-256 ${events.sha256}`);
  check("Sources", same(describeSources(records), manifest.provenance.sources), "each source's count and times match the records");

  const c = manifest.coverage;
  const whole = { from: c.from_ledger, through: c.through_ledger };
  const segments = mergeRanges(manifest.provenance.scans.filter((s) => s.from_ledger !== null).map((s) => ({ from: s.from_ledger, through: s.through_ledger })));
  const missing = missingFrom(whole, segments);
  const consistent =
    same(segments, ranges(c.segments)) &&
    same(missing, ranges(c.missing)) &&
    c.through_ledger === segments.at(-1)?.through &&
    c.complete === (missing.length === 0) &&
    c.ledgers_read === ledgersIn(segments) &&
    c.ledgers_missing === ledgersIn(missing);
  check("Coverage", consistent, consistent ? `ledgers ${whole.from} to ${whole.through}, ${missing.length ? `${c.ledgers_missing} of them never read` : "all read"}` : "the coverage figures don't follow from the scans");
  const outside = records.find((r) => !segments.some((s) => r.ledger >= s.from && r.ledger <= s.through));
  check("Events within coverage", !outside, outside ? `${outside.event_id} is from a ledger the archive doesn't cover` : "every event is from a covered ledger");
  return finish(manifest);
}
