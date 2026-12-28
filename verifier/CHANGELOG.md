# Changelog

All notable changes to @tugma/verify. Releases are published on GitHub (tags `verify-v*`) as a tarball with its SHA-256. Within version 1 of the export formats, a release never changes a verdict for the same file and contract state.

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
