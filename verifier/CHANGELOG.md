# Changelog

All notable changes to @tugma/verify. Releases are published on GitHub (tags `verify-v*`) as a tarball with its SHA-256. Within version 1 of the export formats, a release never changes a verdict for the same file and contract state.

## 1.0.0

Final release of Deliverable 3: the 0.2.0 API, now with RPC failover, declared stable for export format version 1.

- RPC failover: `createChainReader` takes `rpcUrls` and tries the endpoints in order, retrying each first and moving on only when a call throws; a simulation error is the contract's answer and is never failed over. The endpoint that answered is tried first next time and is named by `reader.rpcEndpoint`. One endpoint behaves exactly as before.
- `createFailover` exported and typed; `NetworkConfig.rpcUrls`, `ChainReader.rpcUrls` and `ChainReader.rpcEndpoint` declared.
- `tugma-verify --rpc` can be repeated, and the browser page accepts several endpoints.
- The twelve compatibility fixtures also run through the real chain reader with the first endpoint unreachable, with unchanged verdicts.
- No verdict, output or exit code changed from 0.2.0.

## 0.2.0

First installable, typed release of the existing verifier.

- TypeScript declarations for the whole public API (`types/`), checked against real usage with `tsc` in CI.
- Two entry points: `@tugma/verify` (Node.js) and `@tugma/verify/browser` (no Node.js modules; pass the SDK's browser build).
- Typed reference-archive and provenance results: `checkReference`, `verifyReferenceArchive` (pinned checksum, per-reference checks, optional corroboration through Horizon) and `referenceProvenance` (CONFIRMED, UNCONFIRMED or GAP per attested version), with the refusal codes shared with the collector and the TUGMA API.
- `tugma-verify references` checks a reference archive and, with `--package`, lists each version's provenance. Every existing command, output and exit code is unchanged.
- The browser page also checks an evidence record with its package, and reference archives.
- Twelve compatibility fixtures (original, modified, mismatched, malformed and signed exports, per-document checks, history and provenance) reach the same verdict in the library, the CLI and a browser.
- API reference (`docs/verifier-api.md`) and separate TypeScript and browser examples (`examples/`).
- Package format version 1 is unchanged.
