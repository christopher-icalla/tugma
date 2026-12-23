# Reference provenance

The contract stores each attested version's canonical hash, ledger and signers, but not the hash of the transaction that attested it. TUGMA keeps that transaction reference separately, and the reviewer view now says how far each one can be relied on.

Every attested version carries one of three badges in **Reports** (the Stellar panel and its earlier versions), the **package timeline** and the printable **audit report**.

| Badge | Meaning |
|---|---|
| **Confirmed** | The transaction hash was confirmed. Its source is shown: *submitted through TUGMA* (the network accepted the exact envelope TUGMA prepared), *matched to the Attested event* (retained RPC events: the event at the ledger the contract stored names the same organization, package, version and canonical hash), *trusted local capture* or *corroborated import* (see [archive-based reference recovery](archive-recovery.md)). |
| **Unconfirmed candidate** | A hash is recorded, but nothing has confirmed it yet. It was recorded before provenance was tracked, the network or an archive showed a different transaction (a conflict), or it is an imported candidate no endpoint has corroborated. The reason is shown with the badge. |
| **Coverage gap** | The version is on-chain, but no transaction hash could be found because the RPC no longer holds events for that ledger (about 7 days on public Testnet RPCs). The ledger number still locates the version. |

The badge is about the transaction reference only. The canonical hash, version and signers are always read from the contract, and a matching hash proves package integrity, not that the contents are true.

## How a reference gets its state

- **Submit.** An attestation submitted through TUGMA, single-signer or two-party, is stored as *Confirmed, submitted through TUGMA*.
- **Sync from chain.** For every on-chain version:
  - a confirmed reference is kept as it is; sync never downgrades one;
  - an unconfirmed hash is checked against the Attested event. A match confirms it. A different transaction is reported as a conflict, and the recorded hash is kept but stays unconfirmed. If the event is no longer available, the hash stays unconfirmed;
  - a version with no local hash takes the event's hash as *Confirmed, matched to the Attested event*, or becomes a coverage gap if there is no event.
- The sync message lists versions with a gap or an unconfirmed reference, and the audit log records the count in each state.

## Existing records

The migration `20261218090000_reference_provenance` adds `reference_source`, `reference_confirmed_at` and `reference_note` to `stellar_attestations`. It marks a hash as a confirmed submission when the audit log shows that a submit through TUGMA returned it (`package:attest` or `package:cosign`). Any other existing hash starts as an unconfirmed candidate until the next **Sync from chain**.

## API

Each attestation in `GET /api/evidence-packages` (and in sync results) has a `provenance` object:

```json
{ "status": "CONFIRMED", "source": "RPC_EVENT", "confirmed_at": "2026-12-18T02:00:00.000Z", "note": null, "archive": null }
```

`status` is `CONFIRMED`, `UNCONFIRMED` or `GAP`. `source` is `SUBMISSION`, `RPC_EVENT`, `TRUSTED_CAPTURE`, `CORROBORATED_IMPORT`, `IMPORT` (an unconfirmed candidate) or `null`. `archive` is `null` unless the reference came from an archive import. `note` explains an unconfirmed reference or a gap. Each package also has `provenance_summary`, for example `{ "CONFIRMED": 2, "UNCONFIRMED": 0, "GAP": 1 }`, and the attested events in `GET /api/evidence-packages/:id/timeline` carry the same `provenance` object.

Archive imports (Sprint 2, Deliverable 2) add the trusted capture and corroborated import sources: see [archive-recovery.md](archive-recovery.md).
