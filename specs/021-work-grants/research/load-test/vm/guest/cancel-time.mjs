// Where the time of a `grant cancel` goes: until the request is in the host's record, and from there until the
// work has gone. Beside them, how long a command that only reads that record takes to start and finish here.
//
//   node cancel-time.mjs
import { execFileSync } from "node:child_process";
import {
  ENV, GUEST, hostRows, log, LT, processesWith, run, setGrants, setupGateway, sleep, startGateway, until,
} from "./lib.mjs";

const hundredfold = `${LT}/bin/hundredfold`;
const TIMES = 9;
const seconds = (from, to = performance.now()) => Math.round(to - from) / 1000;
const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return `median ${sorted[Math.floor(sorted.length / 2)]} s, ${sorted[0]} to ${sorted.at(-1)} s`;
};

setupGateway();
await startGateway();
await setGrants({ grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 2 });

const reads = [];
for (let at = 0; at < TIMES; at++) {
  const from = performance.now();
  execFileSync(hundredfold, ["grant", "list"], { env: ENV, stdio: "ignore" });
  reads.push(seconds(from));
}

const written = [];
const gone = [];
const between = [];
for (let at = 0; at < TIMES; at++) {
  const tag = `cancel-${at}-x`;
  const row = () => hostRows().findLast((found) => found.command.includes(`${tag} `));
  const atWork = () => processesWith(`work.mjs ${tag} `).filter(({ line }) => !line.includes(" grant run "));
  const caller = run(hundredfold, ["grant", "run", "--", `${LT}/node`, `${GUEST}/work.mjs`, tag, "0", "600"]);
  const returned = new Promise((resolve) => caller.on("exit", resolve));
  await until(() => atWork().length, 120_000, "the work to appear", 100);
  const { id } = row();
  const since = performance.now();
  const cancel = new Promise((resolve) => run(hundredfold, ["grant", "cancel", id]).on("exit", resolve));
  let asked = null;
  let last = since;
  while (performance.now() - since < 30_000) {
    if (asked === null && row().state === "cancelled") asked = performance.now();
    if (atWork().length) last = performance.now();
    else if (asked !== null) break;
    await sleep(50);
  }
  await Promise.all([cancel, returned]);
  written.push(seconds(since, asked));
  gone.push(seconds(since, last));
  between.push(seconds(asked, Math.max(asked, last)));
}

log(`grant list, start to finish: ${spread(reads)}`);
log(`grant cancel run -> request in the record: ${spread(written)}`);
log(`grant cancel run -> work last seen: ${spread(gone)}`);
log(`request in the record -> work last seen: ${spread(between)}`);
process.exit(0);
