# Archive-based reference recovery

Public Testnet RPCs keep contract events, and the transactions behind them, for about 7 days. After that, a version that is on-chain but has no recorded transaction hash shows as a **coverage gap**: the contract still holds its canonical hash, version and ledger, but not which transaction attested it.

Archive recovery fills that gap from a retained capture, and says where every reference came from. It is in both the standalone collector (`tugma-collect lookup`) and the TUGMA app (**Reports → Archive import**, and **Inspect reference** on each attested version).

## Where a reference comes from

| Source | Badge | When |
|---|---|---|
| Submission | Confirmed, *submitted through TUGMA* | The network accepted the envelope TUGMA prepared. |
| Retained RPC events | Confirmed, *matched to the Attested event* | A sync found the Attested event at the ledger the contract stored. |
| Trusted local capture | Confirmed, *trusted local capture* | From the operator's own collector store, or an archive whose SHA-256 the operator pinned in configuration. |
| Corroborated import | Confirmed, *corroborated import* | From any other archive, after a configured RPC or Horizon endpoint returned the same transaction and it passed every check. |
| Imported candidate | Unconfirmed candidate | From an unpinned archive that nothing has corroborated yet. Never confirmed on the archive's word. |

The reviewer sees the source, the archive's SHA-256, the Attested event's id and the corroborating endpoint (if any) under **Inspect reference**, with every import that mentioned the version, and in the printable audit report.

## What every candidate must pass

A reference (`collector/schema/reference.v1.schema.json`) carries the Attested event's XDR and the transaction's envelope and result. The same checks run in the collector (`collector/src/reference.js`) and the API (`backend/src/stellar/reference-check.ts`), against the same fixtures (`docs/events/references/fixtures.json`):

| Check | Refused with |
|---|---|
| Network passphrase is the configured one | `WRONG_NETWORK` |
| Contract is the configured one | `WRONG_CONTRACT` |
| Organization, package and version are the version's | `PACKAGE_MISMATCH` |
| Canonical hash is the one the contract holds | `HASH_MISMATCH` |
| Ledger is the one the contract stored | `LEDGER_MISMATCH` |
| The event XDR decodes to an Attested event with those values | `EVENT_MISMATCH` |
| The envelope hashes, with the passphrase, to the transaction hash | `ENVELOPE_CHANGED` |
| The envelope is one `attest` call on the contract with that attester, organization, package and hash | `ENVELOPE_MISMATCH` |
| The result is a successful contract call | `NOT_SUCCESSFUL` |
| Its success hash equals SHA-256 of *InvokeHostFunctionSuccessPreImage* (returned version + this Attested event) | `CALL_METADATA_MISMATCH` |

The last check ties the event to the call: a successful Soroban call's result commits to its return value and the events it emitted. The envelope hash makes a changed envelope fail. Neither proves the result is the network's (a result can be made up), which is why only a trusted capture or the network's own copy confirms a reference.

## Trust

- **Your collector store** (`--db`) is always trusted. Its events carry no transaction, so the transaction is fetched (RPC, then Horizon) and checked.
- **An archive is trusted when its checksum is pinned**: the SHA-256 of its data file (`references.jsonl`, or `events.jsonl` for an event archive), worked out from the bytes and never read from the manifest. `tugma-collect` prints it on export.
  - CLI: `--trust-sha256 SHA` or `COLLECTOR_TRUSTED_SHA256`.
  - API: `STELLAR_TRUSTED_ARCHIVE_SHA256` (comma-separated).
- **Anything else** is an imported candidate until `STELLAR_RPC_URL` / `--rpc` or `STELLAR_HORIZON_URL` / `--horizon` (default `https://horizon-testnet.stellar.org`) returns the same transaction and the network's copy passes every check. If the network's copy fails a check (for example it is not successful), the candidate is rejected.

## Confirmed references are kept

An import never replaces a confirmed reference. When an archive names another transaction for a version, the import reports a **conflict** and keeps what is on record; an unconfirmed recorded hash stays unconfirmed with the conflict as its note. Each import is recorded (`stellar_reference_imports`: archive format, version, checksum, trusted or not, who, when, and the outcome of every candidate) and audited as `reference:import`.

| Outcome | Meaning |
|---|---|
| `RECOVERED` | Filled a coverage gap with a confirmed reference |
| `CONFIRMED_EXISTING` | Confirmed the hash already on record |
| `ALREADY_CONFIRMED` | The same hash was already confirmed; kept |
| `CANDIDATE` | Recorded as an unconfirmed candidate (not corroborated) |
| `CONFLICT` | Disagrees with the hash on record; the record is kept |
| `REJECTED` | Failed a check (code given) |
| `NO_LOCAL_VERSION` | That version isn't synced here; sync the package, then import again |

## Making and using an archive

```bash
cd collector
# From your store while the transactions are still served (RPC ~7 days, Horizon longer)
node bin/tugma-collect.js references --db tugma-events.db --out ../refs/v1.0.0 --archive-version 1.0.0
# Or from a published event archive
node bin/tugma-collect.js references --from-archive ../docs/events/v1.0.0 --contract C… --out ../refs/v1.0.0 --archive-version 1.0.0
node bin/tugma-collect.js verify-references ../refs/v1.0.0        # offline

# Look one version up
node bin/tugma-collect.js lookup --contract C… --org org_… --package pkg-… --version 1 \
  --hash <canonical sha256> --ledger <ledger> --archive ../refs/v1.0.0 [--trust-sha256 <sha256>] [--recorded <tx>]
```

`lookup` exits 0 when confirmed, 2 when not confirmed (candidate or nothing found), 4 on a conflict.

In the app, **Reports → Archive import** takes the archive's `manifest.json` and its data file, shows the checksum and whether it is pinned, and lists the outcome of every candidate. Importing needs `package:attest` (Admin, Compliance); anyone in the organization can inspect references and imports.

## API

- `POST /api/stellar/reference-imports` `{ manifest, data }`: `data` is the data file's text, so the checksum covers exactly the pinned bytes (up to 5 MB).
- `GET /api/stellar/reference-imports`: recent imports and the pinned checksums.
- `GET /api/stellar/packages/:id/references/:version`: one version's reference, its `provenance` (with `archive: { import_id, sha256, event_id, corroborated_by }`) and the import `history` about it.

Migration `20261223090000_reference_import` is additive: four nullable columns on `stellar_attestations` and the new `stellar_reference_imports` table.

## Published evidence

- [docs/events/references/v1.0.0](events/references/v1.0.0): the reference archive for the 7 attestations of event archive v1.0.0 (SHA-256 `f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb`). The transactions were read from Horizon after the RPC's window had passed.
- [docs/validation/reference-recovery](validation/reference-recovery): the 5 expected references, the recovery run and its recordings with their provenance.

Archive provenance records where evidence came from. It does not by itself establish ledger inclusion or the honesty of a provider: that is what pinning (your own capture) and corroboration (the network's copy) are for.
