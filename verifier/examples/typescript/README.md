# TypeScript example

Uses the released package, not the source in this repository.

```bash
# from a release: put the tarball next to this folder's parent, named tugma-verify.tgz
curl -LO https://github.com/christopher-icalla/tugma/releases/download/verify-v1.0.0/tugma-verify-1.0.0.tgz
mv tugma-verify-1.0.0.tgz ../../tugma-verify.tgz
npm install
npm run build
node dist/check.js package path/to/tugma-pkg-2026-01-01-2026-03-31.json
node dist/check.js archive ../../../docs/events/references/v1.0.0 CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3 f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb
```

`scripts/check-install.mjs` does the same in a fresh temporary project: it packs the verifier, installs the tarball, compiles this example with `strict` TypeScript and runs the archive check.
