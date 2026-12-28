import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("./fixtures/", import.meta.url);
/** The compatibility fixtures, in order. */
export const FIXTURES = readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));
