/** Runs one fixture through the browser page's own logic (web/check.js), as files dropped on it. */
import { checkFiles } from "../../web/check.js";
import { fixtureChain } from "./fixture-chain.js";

export function droppedFiles(fixture) {
  const i = fixture.input;
  if (fixture.kind === "evidence") return [{ name: "evidence.json", text: JSON.stringify(i.evidence) }, { name: "package.json", text: JSON.stringify(i.package) }];
  if (fixture.kind === "provenance") {
    return [
      { name: "manifest.json", text: i.archive.manifest },
      { name: "references.jsonl", text: i.archive.data },
      { name: "package.json", text: JSON.stringify(i.package) },
    ];
  }
  return [{ name: "package.json", text: JSON.stringify(i.package) }];
}

export async function runPage(sdk, fixture) {
  const chain = fixtureChain(sdk, fixture.chain);
  return checkFiles(sdk, droppedFiles(fixture), chain, { networkPassphrase: chain.networkPassphrase, trustedSha256: fixture.input.trusted_sha256 ?? [] });
}
