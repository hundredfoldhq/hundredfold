// A command that wants the whole machine: `burn.mjs <threads> <seconds> <tag> [file]` keeps every thread
// busy for that long, and with a file for as long after that as the file is not there.
import fs from "node:fs";
import { isMainThread, Worker, workerData } from "node:worker_threads";

if (isMainThread) {
  const [threads, seconds] = process.argv.slice(2).map(Number);
  const file = process.argv[5];
  const over = new Int32Array(new SharedArrayBuffer(4));
  for (let at = 0; at < threads; at++) new Worker(new URL(import.meta.url), { workerData: over });
  const from = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - from < seconds * 1000 || (file && !fs.existsSync(file))) return;
    Atomics.store(over, 0, 1);
    clearInterval(timer);
  }, 200);
} else {
  while (!Atomics.load(workerData, 0)) for (let spin = 0; spin < 1e5; spin++);
}
