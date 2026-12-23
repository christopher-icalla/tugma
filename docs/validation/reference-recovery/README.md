# Reference recovery run (Sprint 2, D2)

Archive-based reference recovery, recorded against **live Stellar Testnet** on 2026-12-23, with synthetic packages only. How it works: [docs/archive-recovery.md](../../archive-recovery.md).

## Controlled event unavailability

The seven attestations of [event archive v1.0.0](../../events/v1.0.0) are in ledgers 6276250 to 6276262 of the separate Testnet contract `CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3`. At recording time the public RPC served ledgers 6279794 to 6400753, and `getTransaction` answered NOT_FOUND for all 5 expected references. Nothing was simulated: the RPC no longer held these events or transactions, so "Sync from chain" leaves every version as a coverage gap.

The trusted capture is [reference archive v1.0.0](../../events/references/v1.0.0), SHA-256 `f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb`, pinned with `--trust-sha256` (CLI) and `STELLAR_TRUSTED_ARCHIVE_SHA256` (API).

## The 5 expected references ([expected.json](expected.json))

| Package | Version | Ledger | Transaction | CLI | App |
|---|---|---|---|---|---|
| `pkg-2026-02-02-2026-02-02` | 1 | 6276252 | `40425832cbc9c7fa4450b453478cc4d6c998380377174567bb68fc53e99569da` | Confirmed, trusted local capture | Recovered, trusted local capture |
| `pkg-2026-02-03-2026-02-03` | 1 | 6276254 | `295e8a9c4df4f86dcc98a2c777f9e0fa76b6d9977e152be03c39aee688709d89` | Confirmed, trusted local capture | Recovered, trusted local capture |
| `pkg-2026-02-04-2026-02-04` | 1 | 6276256 | `76e332f5ec66fabacc5339536d932445f65d31615da20600504de9d55fafb2c6` | Confirmed, trusted local capture | Recovered, trusted local capture |
| `pkg-2026-02-05-2026-02-05` | 1 | 6276258 | `b9fc531461bfae94b83a6ffabbdd5757248c8e17eb26b51e874b5cbb5de0f838` | Confirmed, trusted local capture | Recovered, trusted local capture |
| `pkg-2026-02-06-2026-02-06` | 1 | 6276260 | `466aa2dc59aa44600070577e59ff2abd1c4519782fb629db7b39e8f215af1256` | Confirmed, trusted local capture | Recovered, trusted local capture |

All 5 were recovered from the trusted capture in both the CLI (with Horizon turned off, so nothing but the archive was used) and the app.

## Rejections

| Case | Code | CLI | App |
|---|---|---|---|
| Reference made for the public network | `WRONG_NETWORK` | rejected | rejected |
| Reference naming TUGMA's main contract | `WRONG_CONTRACT` | rejected | rejected |
| One byte of the envelope changed | `ENVELOPE_CHANGED` | rejected | rejected |
| Package 1's claim with package 2's event and envelope | `HASH_MISMATCH` / `EVENT_MISMATCH` | rejected | rejected |
| The contract holds another hash for the version | `HASH_MISMATCH` | rejected | – |
| Another call's result | `CALL_METADATA_MISMATCH` | – | rejected |

The full set of 12 cases is in [fixtures.json](../../events/references/fixtures.json) and runs in both test suites.

## Corroboration and conflicts (CLI)

- The same archive **unpinned**: confirmed as a *corroborated import* after `https://horizon-testnet.stellar.org` returned the same transaction live.
- Unpinned with no endpoint able to corroborate: stays an *imported candidate* (exit 2).
- The published **event archive**, unpinned: each transaction fetched from Horizon and checked, then confirmed.
- A confirmed reference that differs from `--recorded`: reported as a **conflict** (exit 4).

The API covers the same paths end to end in `backend/test/reference-import.e2e-spec.ts`, including keeping a confirmed reference and reporting the conflict, and refusing a candidate the network contradicts.

## Recordings and their provenance

| File | What | SHA-256 |
|---|---|---|
| [cli-recording.cast](cli-recording.cast) | asciinema v2 recording of the CLI run (`asciinema play cli-recording.cast`) | `5a282a6412735f3226234dc41a8feffef1963a0ab196a80545fcca6587959ecf` |
| [cli-transcript.txt](cli-transcript.txt) | the same output as plain text | `13b7883dfe86e853bf64a6993ffa5a444287eb487675d9bb11fa8431f39ef12c` |
| [app-recording.webm](app-recording.webm) | the app: sync shows gaps, a crafted archive is rejected, the pinned archive recovers, a reviewer inspects a reference | `112308df9d63d769e8e1445e7be239b74e24a379f6779b3df390ce04aa91a968` |
| app-1-gaps.png … app-4-inspect.png | stills from the app recording | in [app-run.json](app-run.json) |

[cli-run.json](cli-run.json) and [app-run.json](app-run.json) record, for each run: when it was recorded, the recorder script, the source commit it ran (`b8ac4df` for the CLI, `12dc5fc` for the app, both from a clean tree), the network, contract and endpoints, every step with its exit code or API outcome, and the checksums above. CLI: 16 of 16 steps as expected. App: 4 of 4 checks passed.

## Reproduce

```bash
cd collector && node capture/record-recovery.js          # CLI run, live Testnet
# App: throwaway Postgres, API with STELLAR_CONTRACT_ID=CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3
# and STELLAR_TRUSTED_ARCHIVE_SHA256=f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb, then
DATABASE_URL=… node backend/scripts/reference-recovery-demo.js
APP_URL=http://localhost:3000 LOGIN_EMAIL=… LOGIN_PASSWORD=… node docs/validation/reference-recovery/record-app.mjs .   # needs Playwright
```
