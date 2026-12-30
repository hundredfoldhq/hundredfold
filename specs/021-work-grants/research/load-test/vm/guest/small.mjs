// What an agent that is doing nothing heavy does all day: start a small program. `small.mjs <times>`
// prints how long each start took, in milliseconds.
import { execFileSync } from "node:child_process";

const took = [];
for (let at = 0; at < Number(process.argv[2]); at++) {
  const from = performance.now();
  execFileSync(process.execPath, ["-e", ""]);
  took.push(Math.round(performance.now() - from));
}
console.log(JSON.stringify(took));
