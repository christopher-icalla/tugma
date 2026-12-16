#!/usr/bin/env node
// node:sqlite works, but Node still announces it as experimental on every start. Drop that one warning only.
const warn = process.emitWarning;
process.emitWarning = (warning, ...rest) => (/SQLite is an experimental/.test(String(warning?.message ?? warning)) ? undefined : Reflect.apply(warn, process, [warning, ...rest]));

const { main } = await import("../src/cli.js");
process.exitCode = await main(process.argv.slice(2));
