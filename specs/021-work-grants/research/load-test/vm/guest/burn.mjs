// A command that wants the whole machine: `burn.mjs <threads> <seconds> <tag>` keeps every thread busy.
import { isMainThread, Worker, workerData } from "node:worker_threads";

if (isMainThread) {
  const [threads, seconds] = process.argv.slice(2).map(Number);
  for (let at = 0; at < threads; at++) new Worker(new URL(import.meta.url), { workerData: Date.now() + seconds * 1000 });
} else {
  while (Date.now() < workerData) for (let spin = 0; spin < 1e5; spin++);
}
