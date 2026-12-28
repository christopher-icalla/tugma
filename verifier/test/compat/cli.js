/** Runs one fixture through the command line (src/cli.js main), reading its files from memory. */
import * as sdk from "@stellar/stellar-sdk";
import { main } from "../../src/cli.js";
import { fixtureChain } from "./fixture-chain.js";

export async function runCli(fixture) {
  const input = fixture.input;
  const files = {
    "package.json": JSON.stringify(input.package),
    "evidence.json": JSON.stringify(input.evidence ?? null),
    "manifest.json": input.archive?.manifest,
    "references.jsonl": input.archive?.data,
  };
  let argv;
  if (fixture.kind === "evidence") argv = ["evidence", "evidence.json", "--package", "package.json", "--json"];
  else if (fixture.kind === "provenance") {
    argv = ["references", "archive", "--package", "package.json", "--contract", fixture.chain.contract_id, "--json",
      ...(input.trusted_sha256 ?? []).flatMap((s) => ["--trust-sha256", s])];
  } else argv = ["package.json", "--json"];
  const out = [];
  const err = [];
  const code = await main(argv, {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    readFile: async (p) => {
      const name = String(p).split(/[\\/]/).pop();
      if (files[name] === undefined) throw new Error(`no file ${name}`);
      return files[name];
    },
    reader: () => fixtureChain(sdk, fixture.chain),
    sdk,
  });
  return { code, result: out.length ? JSON.parse(out.join("\n")) : null, stderr: err.join("\n") };
}
