# @tugma/collector

Collects the TUGMA attestation contract's public events (`attested`, `countersigned`, `signer_changed`) from Stellar Testnet and publishes them as archives anyone can check. It runs on its own: no TUGMA account, key, server or database.

It exists because events don't last. Public Testnet RPCs keep them for about 7 days, and then who attested or countersigned a package, and in which transaction, can no longer be asked for.

```bash
corepack enable && pnpm install --frozen-lockfile     # Node.js 22.13 or newer
node bin/tugma-collect.js catch-up                    # read everything the RPC still has, then stop
node bin/tugma-collect.js poll                        # the same, then keep going
node bin/tugma-collect.js status                      # what is stored, covered and missing
node bin/tugma-collect.js export --out ./v1.0.0 --archive-version 1.0.0
node bin/tugma-collect.js verify ./v1.0.0             # offline
node bin/tugma-collect.js references --out ./refs/v1.0.0 --archive-version 1.0.0   # add each attestation's transaction
node bin/tugma-collect.js verify-references ./refs/v1.0.0
node bin/tugma-collect.js lookup --org … --package … --version 1 --hash … --ledger … --archive ./refs/v1.0.0
pnpm test
```

Recovering transaction references from archives once the RPC has dropped them, and what makes one trusted: [docs/archive-recovery.md](../docs/archive-recovery.md).

How to run it, recover it and read its results: [docs/collect-events.md](../docs/collect-events.md). Published archives: [docs/events](../docs/events/README.md).

| Path | |
|---|---|
| `src/rpc.js` | Soroban RPC through `@stellar/stellar-sdk`: pages of events, retries, refusals |
| `src/collect.js` | Catch-up, polling and replay: how far each page reached, and what retention took |
| `src/store.js` | One SQLite file (built into Node). A page's events and the checkpoint are one transaction |
| `src/event-id.js`, `src/coverage.js` | Event ids and cursors; ledger ranges and gaps |
| `src/decode.js`, `src/record.js` | Event XDR to public fields, and the archive's lines |
| `src/archive.js`, `src/verify-archive.js` | Publishing an archive and checking one |
| `src/reference.js` | One transaction reference, checked offline: envelope hash, attest call, call result |
| `src/transactions.js` | A transaction's envelope and result from the RPC, then Horizon |
| `src/reference-archive.js` | Building, publishing, reading and checking reference archives |
| `src/lookup.js` | Finding a version's reference: trusted captures, corroboration, conflicts |
| `schema/` | JSON Schemas of an event line, a reference line and both manifests |
| `capture/` | Makes synthetic Testnet events and compares archives with them. The only code that signs |
| `test/` | Against a stand-in RPC over HTTP, including killing the process around a commit |
