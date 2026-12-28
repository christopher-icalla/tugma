# Browser example

A static page that checks a package with the released browser entry, `@tugma/verify/browser`.

```bash
curl -LO https://github.com/christopher-icalla/tugma/releases/download/verify-v1.0.0/tugma-verify-1.0.0.tgz
mkdir -p vendor && tar -xzf tugma-verify-1.0.0.tgz && mv package vendor/tugma-verify
npx serve .        # any static server: browsers refuse ES modules from file:// URLs
```

The page loads the Stellar SDK's browser build from jsDelivr with an integrity hash and maps `@tugma/verify/browser` to the unpacked release with an import map, so no bundler is needed. With a bundler, install the tarball and `import { createChainReader, verifyPackage, TESTNET } from "@tugma/verify/browser"` instead.

The full verifier page, which also checks evidence records, batches and reference archives, is in `verifier/web/`.
