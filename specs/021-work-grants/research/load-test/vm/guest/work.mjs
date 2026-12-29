// The work of one ending: `work.mjs <tag> <exit code> <seconds>`. It leaves a detached grandchild
// behind, as a test run that starts a server does, so "nothing left running" means something.
import { spawn } from "node:child_process";

const [tag, code, seconds] = process.argv.slice(2);
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", `left-by-${tag}`], { detached: true, stdio: "ignore" }).unref();
setTimeout(() => process.exit(Number(code)), Number(seconds) * 1000);
