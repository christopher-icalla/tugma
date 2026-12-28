# @tugma/verify

Standalone, open-source (MIT) verifier for TUGMA evidence packages. Give it a package file downloaded from TUGMA and it rebuilds the canonical JSON, recalculates the SHA-256 and reads the attestation from the Stellar Testnet contract through Soroban RPC. For a two-party (multisig) attestation it also reads the attester account and its transaction from Stellar Horizon and verifies both signatures. It never calls TUGMA's API.

A `VALID` result establishes package integrity, not that the contents are true or that the organization is compliant.

```bash
corepack enable && pnpm install --frozen-lockfile
node bin/tugma-verify.js tugma-pkg-2026-01-01-2026-03-31.json   # command line
node bin/tugma-verify.js batch ./packages/                      # many packages at once
node bin/tugma-verify.js diff v1.json v2.json                   # what changed between two packages
node bin/tugma-verify.js signers pkg.json                       # who attested and countersigned each version (and both signers of a two-party attestation)
pnpm web                                                         # browser: http://localhost:8787/web/
pnpm demo                                                        # valid vs. modified package, offline
pnpm test
```

| Path | |
|---|---|
| `src/canonical.js`, `src/hash.js` | Canonical JSON and SHA-256 (Web Crypto), identical to the API's |
| `src/chain.js` | Read-only contract client over Soroban RPC; the Stellar SDK is passed in |
| `src/verify.js` | The checks and results |
| `src/bulk.js` | Checking many packages at once |
| `src/diff.js` | Comparing two packages |
| `src/signers.js` | Signer history audit |
| `src/multisig.js` | Two-party attestations: the attester account's signers and thresholds (Horizon) and each signature on the attestation transaction, verified locally |
| `src/cli.js`, `bin/tugma-verify.js` | Command line |
| `web/` | Browser page (static files) |
| `test/vectors.json` | Test vectors shared with the backend |

## Install a release

Each release on GitHub (tags `verify-v*`) has `tugma-verify-<version>.tgz` and its SHA-256:

```bash
sha256sum -c tugma-verify-0.2.0.tgz.sha256
npm install ./tugma-verify-0.2.0.tgz
```

```ts
import { testnetReader, verifyPackage } from "@tugma/verify";          // Node.js
import { createChainReader, TESTNET } from "@tugma/verify/browser";    // browsers: pass globalThis.StellarSdk
```

TypeScript declarations are included. The API is documented in [docs/verifier-api.md](../docs/verifier-api.md), with examples in [examples/typescript](examples/typescript) and [examples/browser](examples/browser).

```bash
node bin/tugma-verify.js references ../docs/events/references/v1.0.0 --contract CDAAGUZX… --trust-sha256 f1405220…   # a reference archive
pnpm typecheck          # the declarations against real usage
pnpm test:browser       # the twelve compatibility fixtures in headless Chromium
pnpm check:install      # pack, install in a clean project, compile and run
```

| Path | |
|---|---|
| `src/reference.js`, `src/archive.js`, `src/provenance.js` | Transaction references, reference archives and per-version provenance (the collector's and the API's rules) |
| `src/browser.js`, `types/` | Browser entry and TypeScript declarations |
| `test/compat/` | The twelve compatibility fixtures and their library, CLI and browser runners |
| `examples/` | TypeScript and browser examples using the released package |
| `CHANGELOG.md` | What each release changed |

Full guide: [docs/verify-a-package.md](../docs/verify-a-package.md).
