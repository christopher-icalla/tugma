# Contract event archives

Events of the TUGMA attestation contract, collected from Stellar Testnet by [`collector/`](../../collector/). How they are made and what they show: [the runbook](../collect-events.md).

| Archive | Contract | Ledgers | Events | Packages | Content SHA-256 |
|---|---|---|---|---|---|
| [v1.0.0](v1.0.0/) | [`CDAAGUZX…ML6I3`](https://stellar.expert/explorer/testnet/contract/CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3) | 6264247 to 6276272, complete | 17 | 6 | `e5b0ab2b83e7a2fe997e31d56d00d9f293a2de146cb7f8a08bed30d087294bb0` |

```bash
cd collector && node bin/tugma-collect.js verify ../docs/events/v1.0.0
```

## v1.0.0

The events were made for this archive on December 16, 2026, on a separate deployment of the same WASM as the public contract. **Everything in them is synthetic**: no real organization, payment or person. The keys existed only while the script ran.

[`week-1/`](week-1/) holds what the archive is checked against:

| File | |
|---|---|
| `transactions.json` | Every transaction the script sent, and the event each should have caused |
| `packages/` | The evidence packages whose hashes were attested. They also check with the [package verifier](../verify-a-package.md), with `--contract` set to the one above |
| `run-log.txt` | The capture: killed after its third page, restarted, replayed, exported and checked. Node's notice that its SQLite module is experimental is left out |
| `second-environment.json` | The same ledgers collected again on a clean machine ([run](https://github.com/christopher-icalla/tugma/actions/runs/49741609211)), with no variable but `PATH` set: the content SHA-256 is identical |

The capture started 12,000 ledgers before the contract existed, so its first page was empty, and used 5 events per page.
