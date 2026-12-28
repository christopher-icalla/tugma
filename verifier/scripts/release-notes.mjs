#!/usr/bin/env node
/** Prints one version's section of CHANGELOG.md, plus install lines: node scripts/release-notes.mjs 1.0.0 */
import { readFileSync } from "node:fs";

const version = process.argv[2];
const text = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const start = text.indexOf(`## ${version}`);
if (start < 0) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
const next = text.indexOf("\n## ", start + 4);
const section = text.slice(start, next < 0 ? undefined : next).split("\n").slice(1).join("\n").trim();
console.log(section);
console.log(`
### Install

\`\`\`bash
sha256sum -c tugma-verify-${version}.tgz.sha256
npm install ./tugma-verify-${version}.tgz
\`\`\`

API reference: [docs/verifier-api.md](https://github.com/christopher-icalla/tugma/blob/verify-v${version}/docs/verifier-api.md).`);
