# @tugma/verify API reference

`@tugma/verify` checks TUGMA exports against the attestation contract on Stellar through Soroban RPC, and never calls TUGMA's API. It is released as a versioned tarball on GitHub Releases (tags `verify-v*`), with TypeScript declarations included.

A `VALID` result establishes **package integrity only**: the file is byte-for-byte the package attested on Stellar. It does not establish that the contents are true or that the organization is compliant.

- [Install](#install)
- [Entry points](#entry-points)
- [Chain readers](#chain-readers)
- [Packages](#packages-verifypackage)
- [Evidence records](#evidence-records-verifyevidence)
- [Batches, diffs and signers](#batches-diffs-and-signers)
- [Reference archives and provenance](#reference-archives-and-provenance)
- [Compatibility](#compatibility)
- [Command line](#command-line)

## Install

Download `tugma-verify-<version>.tgz` and its `.sha256` from the release, check the checksum, then install the file:

```bash
sha256sum -c tugma-verify-1.0.0.tgz.sha256
npm install ./tugma-verify-1.0.0.tgz        # or: pnpm add ./tugma-verify-1.0.0.tgz
```

Node.js 22.12 or later. The only runtime dependency is `@stellar/stellar-sdk` 17.2.0.

## Entry points

| Import | For | Notes |
|---|---|---|
| `@tugma/verify` | Node.js | Everything below, plus `testnetReader()`. |
| `@tugma/verify/browser` | Browsers and bundlers | The same API without `testnetReader`: pass the SDK's browser build (`globalThis.StellarSdk`) to `createChainReader`. Imports no Node.js module. |

Both are ES modules with declarations in `types/` (`index.d.ts`, `browser.d.ts`). Format version 1 of every export is supported: `EXPORT_FORMAT` = `tugma.evidence-package`, `EXPORT_FORMAT_VERSION` = `1`, `EVIDENCE_FORMAT` = `tugma.evidence-item`, `REFERENCE_FORMAT` = `tugma.reference`, `REFERENCE_ARCHIVE_FORMAT` = `tugma.reference-archive`.

## Chain readers

```ts
createChainReader(sdk, { rpcUrl, contractId, networkPassphrase, horizonUrl? }): ChainReader
testnetReader(overrides?): ChainReader            // Node.js entry: TESTNET with any field overridden
TESTNET                                            // { rpcUrl, contractId, networkPassphrase, horizonUrl }
```

Give `rpcUrls` instead of `rpcUrl` to fail over between endpoints: they are tried in order, each retried first, and the next one is used only when a call throws (the endpoint could not be reached or failed). A simulation error is the contract's answer and is never failed over. The endpoint that answered is tried first next time, and `reader.rpcEndpoint` names it. With one endpoint the behavior is unchanged. `createFailover` is the same mechanism on its own.

```ts
const chain = createChainReader(sdk, { ...TESTNET, rpcUrls: ["https://soroban-testnet.stellar.org", "https://your-provider.example/soroban"] });
```

A `ChainReader` is read-only: every read is a transaction simulation, nothing is signed or submitted. Its methods are `verify(hash)`, `versionCount(org, packageId)`, `get(org, packageId, version)`, `isSigner(org, address)` and `verifySignedMessage(address, message, signature)`; with a `horizonUrl` it also checks both signatures of a two-party attestation. Any object with these methods can stand in for it (tests, offline tools).

The contract is always taken from the reader, never from the file being checked.

## Packages: verifyPackage

```ts
verifyPackage(bundle: unknown, chain: ChainReader): Promise<PackageResult>
```

The hash is recomputed from the manifest (canonical JSON, SHA-256) and the on-chain record is looked up by that hash, so a file whose manifest and declared hash were both edited still fails.

| `status` | Meaning |
|---|---|
| `VALID` | The recomputed hash is attested on-chain for this package, organization and period |
| `TAMPERED` | The manifest no longer matches the hash it was exported with |
| `NOT_ATTESTED` | No attestation exists for the recomputed hash |
| `MISMATCH` | An attestation exists for the hash, but for another package, organization or period |
| `BAD_SIGNATURE` | The file's export signature (SEP-53) does not check out |
| `INVALID_FILE` | Not a format version 1 package export |

`PackageResult` also carries `checks` (name, ok, detail), `warnings`, `limitation`, `contract_id`, `recomputed_hash`, `declared_hash`, `attestation`, `latest_version`, `history` (every attested version, newest first, marking the one that matches the file), `signature` and `multisig`.

## Evidence records: verifyEvidence

```ts
verifyEvidence(item: unknown, bundle: unknown, chain: ChainReader): Promise<EvidenceResult>
```

Recomputes the record's content hash, finds its `id:content_hash` line in the package manifest, then verifies the package. Statuses: `VALID`, `TAMPERED`, `NOT_IN_PACKAGE`, `PACKAGE_NOT_VALID` (see `result.package`), `INVALID_FILE`.

## Batches, diffs and signers

```ts
verifyMany(entries: { name, bundle? , error? }[], chain): Promise<BatchResult>   // one row per file, all_valid, counts
diffManifests(before, after): ManifestDiff                                       // offline
diffPackages(before, after, chain?): Promise<...>                                // plus which on-chain version each file is
auditSigners(chain, org, packageId, { events? }): Promise<SignerAudit>           // who attested and countersigned each version
```

## Reference archives and provenance

The contract stores each version's canonical hash, ledger and signers, but not the transaction that attested it. Reference archives (written by `tugma-collect references`) carry that transaction with what is needed to check it offline. See [archive-recovery.md](archive-recovery.md) and [reference-provenance.md](reference-provenance.md).

```ts
checkReference(sdk, ref, { networkPassphrase, contractId }, expected?): Promise<ReferenceCheck>
verifyReferenceArchive(sdk, { manifest, data }, options): Promise<ArchiveResult>
horizonTransactions(horizonUrl, fetchJson?): (hash) => Promise<NetworkTransaction | null>
referenceProvenance(chain, org, packageId, archives): Promise<ProvenanceResult>
```

`checkReference` applies the same checks as the collector and the TUGMA API, with the same refusal codes (`REJECT`): `WRONG_NETWORK`, `WRONG_CONTRACT`, `PACKAGE_MISMATCH`, `HASH_MISMATCH`, `LEDGER_MISMATCH`, `EVENT_MISMATCH`, `MISSING_TRANSACTION`, `ENVELOPE_CHANGED`, `ENVELOPE_MISMATCH`, `NOT_SUCCESSFUL`, `CALL_METADATA_MISMATCH`, `MALFORMED`. All three are tested against `docs/events/references/fixtures.json`.

`verifyReferenceArchive` options:

| Option | |
|---|---|
| `networkPassphrase`, `contractId` | What the archive must be for. |
| `trustedSha256` | SHA-256 checksums of archives you captured yourself. The archive's checksum is worked out from the data file's bytes, never read from its manifest. |
| `chain` | Check every reference against what the contract holds for that version (`NO_ATTESTATION` if it holds none). |
| `corroborate` | A function returning the network's copy of a transaction (for example `horizonTransactions(TESTNET.horizonUrl)`); an unpinned archive's reference is confirmed only if that copy passes every check. |

`ArchiveResult.status` is `TRUSTED`, `UNTRUSTED` or `INVALID`. Each reference's `provenance.status` is `CONFIRMED` (source `TRUSTED_CAPTURE` or `CORROBORATED_IMPORT`), `UNCONFIRMED` (`IMPORT`: a candidate) or `REJECTED` (with the code in `note`), and names the archive's SHA-256 and the Attested event's id.

`referenceProvenance` reads every attested version of a package from the contract and gives each the status the TUGMA app shows: `CONFIRMED`, `UNCONFIRMED` or `GAP` (no reference; the ledger still locates the version), with a `summary` count.

Archive provenance records where a reference came from. It does not by itself establish ledger inclusion or a provider's honesty: that is what pinning and corroboration are for.

## Compatibility

`verifier/test/compat/fixtures/` holds twelve fixtures, each a complete case (the files, the contract state and the expected verdict): an original export, two modified ones, a mismatched period, a malformed file, a signed export and one whose signature names another hash, three per-document checks, a superseded version (history) and a pinned reference archive with a coverage gap (provenance). `pnpm test` runs each through the library, the CLI and the page's check path, and `pnpm test:browser` runs them in headless Chromium; all must reach the same verdict.

Within version 1 of the export formats, a release never changes a verdict for the same file and contract state; a change in verdicts is a new major version.

## Command line

`tugma-verify` is installed with the package. Existing commands and exit codes are unchanged; `references` was added in 0.2.0, and from 1.0.0 `--rpc` can be repeated to fail over between endpoints. Run `tugma-verify --help`, or see [verify-a-package.md](verify-a-package.md).

| Exit | Meaning |
|---|---|
| 0 | valid (for `references`: every reference confirmed) |
| 1 | not valid |
| 2 | bad input, or not a version 1 export / an invalid archive |
| 3 | the network could not be reached |
