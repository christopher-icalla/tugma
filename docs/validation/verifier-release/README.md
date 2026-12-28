# Verifier release validation (Sprint 2, Deliverable 3)

Runs recorded on 2026-12-28 on Windows (Node.js 24.11.0) for @tugma/verify 1.0.0. CI repeats all of them on Ubuntu (Node.js 22) on every push and before each release.

| Check | Command | Result |
|---|---|---|
| Unit and compatibility tests | `pnpm test` | 157 tests pass: the twelve fixtures through the library, the CLI, the page's check path, and the real chain reader with the first RPC endpoint down |
| Declarations | `pnpm typecheck` | `tsc` exits 0 on `test/types/usage.ts` (strict) |
| Fixtures in a browser | `pnpm test:browser` | all 12 reach the same verdict in headless Chromium: [browser-fixtures.txt](browser-fixtures.txt) |
| Clean install | `pnpm check:install` | the packed tarball installs in a fresh project, compiles and runs: [install-check.txt](install-check.txt) |

Releases: [verify-v0.2.0](https://github.com/christopher-icalla/tugma/releases/tag/verify-v0.2.0) (typed release) and verify-v1.0.0 (with RPC failover), each with `tugma-verify-<version>.tgz` and its `.sha256`.
