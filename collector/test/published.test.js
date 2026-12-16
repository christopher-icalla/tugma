import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import { FILES } from "../src/archive.js";
import { verifyArchive } from "../src/verify-archive.js";

const EVENTS = join(import.meta.dirname, "..", "..", "docs", "events");
const ajv = new Ajv2020.default({ strict: false, allErrors: true });

for (const version of readdirSync(EVENTS).filter((d) => /^v\d+\.\d+\.\d+$/.test(d))) {
  test(`the published archive ${version} still verifies, and fits the schemas it carries`, () => {
    const dir = join(EVENTS, version);
    const { ok, checks, manifest } = verifyArchive(dir);
    assert.ok(ok, JSON.stringify(checks.filter((c) => !c.ok)));
    assert.equal(`v${manifest.archive_version}`, version);
    const json = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
    assert.ok(ajv.validate(json(FILES.manifestSchema), manifest), ajv.errorsText());
    const valid = ajv.compile(json(FILES.eventSchema));
    for (const line of readFileSync(join(dir, FILES.events), "utf8").trimEnd().split("\n")) assert.ok(valid(JSON.parse(line)), ajv.errorsText(valid.errors));
  });
}
