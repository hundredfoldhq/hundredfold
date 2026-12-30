// The same amount of one-CPU work every time: `fixed.mjs <rounds>` prints the milliseconds it took.
import { createHash } from "node:crypto";

const rounds = Number(process.argv[2]);
const block = Buffer.alloc(1 << 20, 7);
const from = performance.now();
for (let round = 0; round < rounds; round++) createHash("sha256").update(block).digest();
console.log(Math.round(performance.now() - from));
