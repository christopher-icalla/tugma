// Runs the collector as its own process and kills it, without warning, at a chosen point of a chosen
// page: `node crash-child.js <before|after> <page> <command…>`. SIGKILL can't be caught, so nothing is cleaned up.
import { main } from "../src/cli.js";

const [when, page, ...argv] = process.argv.slice(2);
let n = 0;
const die = (point) => () => {
  if (point === "before") n += 1;
  if (point === when && n === Number(page)) process.kill(process.pid, "SIGKILL");
};
process.exitCode = await main(argv, { hooks: { beforeCommit: die("before"), afterCommit: die("after") } });
