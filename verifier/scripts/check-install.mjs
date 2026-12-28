#!/usr/bin/env node
/**
 * Proves the release artifact installs and compiles in a project that has
 * nothing to do with this repository:
 *   1. pack the verifier into a tarball (exactly what a release publishes);
 *   2. copy examples/typescript to a fresh temporary folder and install the tarball;
 *   3. compile it with strict TypeScript against the shipped declarations;
 *   4. run its offline archive check on the published reference archive;
 *   5. import both entry points from the installed package.
 *
 *   node scripts/check-install.mjs [--tarball path/to/tugma-verify-x.y.z.tgz]
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO = resolve(ROOT, "..");
const PINNED = "f1405220a046a9a54ad3e0486f77972f9cef1ecb20feb24077940a95743238cb";
const ARCHIVE_CONTRACT = "CDAAGUZXRMOUR5DUQ7OIZRPTIQIGXEMYE7IIX6NUSO4SWIYAWJWML6I3";
const win = process.platform === "win32";
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", shell: win });

const work = mkdtempSync(join(tmpdir(), "tugma-verify-install-"));
const step = (n, text) => console.log(`[${n}/5] ${text}`);
try {
  let tarball = process.argv.includes("--tarball") ? resolve(process.argv[process.argv.indexOf("--tarball") + 1]) : null;
  if (!tarball) {
    run("corepack", ["pnpm", "pack", "--pack-destination", work], ROOT);
    tarball = join(work, readdirSync(work).find((f) => f.endsWith(".tgz")));
  }
  step(1, `packed ${tarball}`);

  const project = join(work, "project");
  cpSync(join(ROOT, "examples", "typescript"), project, { recursive: true });
  const pkg = JSON.parse(readFileSync(join(project, "package.json"), "utf8"));
  pkg.dependencies["@tugma/verify"] = `file:${tarball.replace(/\\/g, "/")}`;
  writeFileSync(join(project, "package.json"), JSON.stringify(pkg, null, 2));
  run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], project);
  const installed = JSON.parse(readFileSync(join(project, "node_modules", "@tugma", "verify", "package.json"), "utf8"));
  step(2, `installed @tugma/verify ${installed.version} into a clean project`);

  run("npx", ["tsc", "-p", "."], project);
  step(3, "compiled the TypeScript example (strict) against the shipped declarations");

  const out = run("node", ["dist/check.js", "archive", join(REPO, "docs", "events", "references", "v1.0.0"), ARCHIVE_CONTRACT, PINNED], project);
  if (!out.startsWith(`TRUSTED ${PINNED}`)) throw new Error(`unexpected archive check output:
${out}`);
  step(4, `ran the example: ${out.split("\n")[0]}`);

  writeFileSync(join(project, "entries.mjs"),
    "const n = await import('@tugma/verify'); const b = await import('@tugma/verify/browser');\n" +
    "console.log(Object.keys(n).length, Object.keys(b).length, typeof n.testnetReader, typeof b.testnetReader);\n");
  const entries = run("node", ["entries.mjs"], project).trim();
  const [nodeCount, browserCount, nodeReader, browserReader] = entries.split(" ");
  if (nodeReader !== "function" || browserReader !== "undefined" || Number(browserCount) !== Number(nodeCount) - 1) throw new Error(`unexpected entry points: ${entries}`);
  step(5, `imported both entry points (${nodeCount} exports in Node.js, ${browserCount} in the browser entry)`);
  console.log("install check passed");
} finally {
  if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
}
