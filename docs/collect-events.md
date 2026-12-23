# Collecting contract events: runbook

[`collector/`](../collector/) is a command-line program that copies the attestation contract's events from a Soroban RPC into one local file, and publishes them as archives. It needs Node.js 22.13 or newer and an internet connection. It doesn't use TUGMA's server, database or keys, and it never signs anything.

## Start

```bash
cd collector
corepack enable && pnpm install --frozen-lockfile
node bin/tugma-collect.js catch-up --contract C… --from-ledger N --db events.db
```

- `--contract` defaults to TUGMA's public Testnet contract.
- `--from-ledger` is the first ledger the archive will speak for. Use the contract's deployment ledger, or an earlier one, for a complete history. Without it, collection starts at the oldest ledger the RPC still has, and nothing is claimed about earlier ones.
- `--db` is the storage file. It belongs to one contract on one network.

Settings can also come from `COLLECTOR_CONTRACT_ID`, `COLLECTOR_RPC_URL`, `COLLECTOR_NETWORK_PASSPHRASE` and `COLLECTOR_DB`. No other variable is read.

## Keep it running

```bash
node bin/tugma-collect.js poll --contract C… --from-ledger N --db events.db --interval 5
```

Run it under any supervisor that restarts it (systemd, Docker, a cron job with `catch-up`). The same arguments work on every start. **It must run at least once a week**: after about 7 days the RPC drops events for good. Run one collector per file.

## Exit codes

| Code | Meaning | What to do |
|:-:|---|---|
| 0 | Done, nothing missing | |
| 1 | Wrong command or settings | Read the message |
| 2 | Done, but some ledgers were never read | See [Gaps](#gaps) |
| 3 | The RPC failed or can't be trusted | Run again later, or use another `--rpc` |
| 4 | The data contradicts itself | See [Contradictions](#contradictions) |

## Stopping, crashes and restarts

Stop it whenever you like. Ctrl+C finishes the page in hand. A crash, a kill or a power cut is safe too: each page's events, its coverage, any gap and the checkpoint are written in one SQLite transaction, with `synchronous = FULL`. Either all of a page is there or none of it. Run the same command again and it goes on from the last commit.

Back up the `.db` file while the collector is stopped.

## Replay

```bash
node bin/tugma-collect.js replay --from-ledger N [--to-ledger M] --contract C… --db events.db
```

Reads a range again without moving the checkpoint. Events already stored are compared with what the RPC says now, not added twice. Events that were missing are added, and gaps that the RPC can serve are closed.

## How pages are followed

An RPC scans a limited number of ledgers per request, 10,000 on the public Testnet RPC, and answers even if it found nothing. **An empty page is not the end.** The collector works out how far each page reached from its cursor, and stops only at the RPC's latest ledger.

- The first page is asked for by ledger and later ones by cursor, never both, as RPCs refuse that.
- A cursor is only sent back to the RPC that gave it. After a change of `--rpc`, collection goes on by ledger.
- When a page is full, its last ledger may hold more events, so that ledger doesn't count as read yet.
- RPCs that only give each event's own cursor, or use cursors of their own format, work too. An RPC that gives no cursor for an empty page doesn't say how far it looked, so the collector stops with code 3 instead of guessing.

## Gaps

If the RPC has already dropped ledgers that were needed, the collector records which ones, and goes on after them. `status` and every archive list them, and the exit code is 2.

To close a gap, replay it from an RPC with longer history, with the storage file you already have:

```bash
node bin/tugma-collect.js replay --from-ledger N --to-ledger M --rpc https://… --contract C… --db events.db
```

If nobody has those ledgers any more, the gap is permanent. It doesn't mean there were events in it, only that nobody looked. What was attested can still be read from the contract itself with [the verifier](verify-a-package.md); what is lost is the transaction, signer changes, and the order of things.

## Contradictions

- **"now gives event … a different …"**: an event id that is already stored came back with other contents. Ids come from the position on the ledger, so this means Testnet was reset or the RPC is faulty. Nothing is overwritten. Compare with another RPC. After a reset, start a new file.
- **"is at ledger …, but this database was already read up to …"**: the RPC is over 1,000 ledgers behind the file. Same causes, same answer.
- **"Another collector is writing"**: two are running on one file. Stop one.

A reset that has already run past the stored ledger is only noticed when an old event is replayed. Testnet resets are announced in advance: start a new file after each.

## Publish an archive

```bash
node bin/tugma-collect.js export --out ../docs/events/v1.1.0 --archive-version 1.1.0 --notes "…" --contract C… --db events.db
node bin/tugma-collect.js verify ../docs/events/v1.1.0
```

| File | |
|---|---|
| `events.jsonl` | One event per line, in ledger order |
| `manifest.json` | Which ledgers are covered and which are missing, where the events came from and when, and hashes |
| `event.v1.schema.json`, `manifest.v1.schema.json` | What every field means |

A published archive never changes: `export` refuses a folder that isn't empty. For a correction or a longer range, raise `--archive-version`. If a field changes meaning or goes away, raise `format_version` and add a new schema file beside the old one.

Each event has its id, ledger, transaction, public topics and data, the original XDR, the RPC that supplied it first and the capture time. If an RPC address carries an access key, only its host is written.

## What an archive shows

`verify` trusts nothing in the manifest. It rebuilds every event from its XDR and works out every total, hash and range again. That shows the archive is **whole and consistent**.

It doesn't show that the events are Stellar's, as someone could write a consistent archive of events that never happened. For that, collect the same ledgers yourself and compare `content_sha256`, which leaves out who captured the events and when, so two honest collections of the same ledgers have the same one. Once the RPC has dropped them, look the transactions up in an explorer or on Horizon, or read the attestations from the contract.

## Keeping transactions for recovery

An exported event archive names each attestation's transaction but doesn't hold it. Within a week of collecting (while the RPC still serves the transactions, or later from Horizon), make a reference archive too, and pin its checksum where you import it:

```bash
node bin/tugma-collect.js references --out ../refs/v1.0.0 --archive-version 1.0.0
#   SHA-256 f140…38cb (pin this to trust it)
node bin/tugma-collect.js verify-references ../refs/v1.0.0
```

Set `STELLAR_TRUSTED_ARCHIVE_SHA256` on the API (or pass `--trust-sha256` to `lookup`) to that value. An archive someone else hands you needs no pin: its references are confirmed only once the RPC or Horizon returns the same transactions. See [archive-recovery.md](archive-recovery.md).
