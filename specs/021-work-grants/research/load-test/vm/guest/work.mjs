// The work of one ending: `work.mjs <tag> <exit code> <seconds>`. It leaves a detached grandchild
// behind, as a test run that starts a server does, so "nothing left running" means something. When it ends by
// itself it writes down when, on the clock every process here shares: that is the moment its grant ended.
import { spawn } from "node:child_process";
import fs from "node:fs";

const [tag, code, seconds] = process.argv.slice(2);
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", `left-by-${tag}`], { detached: true, stdio: "ignore" }).unref();
setTimeout(() => {
  fs.writeFileSync(new URL(`../run/exit-${tag}`, import.meta.url), String(process.hrtime.bigint()));
  process.exit(Number(code));
}, Number(seconds) * 1000);
