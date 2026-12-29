// Loaded before a command: ends the grant from just before a child is started, and lets this process see that only once the child runs.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const { spawn, spawnSync } = childProcess;
const { EARLY_BEFORE, EARLY_ENDING, EARLY_BUSY_MS, EARLY_HARNESS } = process.env;

function endGrant(args, options) {
  if (EARLY_ENDING !== "cancel") return process.kill(process.pid, EARLY_ENDING);
  // The caller names the grant to its supervisor, which names it to the work.
  const id = options.env.HUNDREDFOLD_GRANT_ID ?? args.at(-1);
  const [harness, host] = JSON.parse(EARLY_HARNESS);
  const { status } = spawnSync(process.execPath, [harness, host, "cancel", id], { env: { ...process.env, NODE_OPTIONS: "" }, stdio: "inherit" });
  if (status !== 0) throw new Error("the grant could not be cancelled");
}

childProcess.spawn = (command, args, options) => {
  if (command !== EARLY_BEFORE) return spawn(command, args, options);
  endGrant(args, options);
  const child = spawn(command, args, options);
  const busy = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(EARLY_BUSY_MS));
  const pipe = child.stdio[3];
  if (!pipe) {
    busy();
    return child;
  }
  // This child begins only once it is told what to do.
  const { end } = pipe;
  pipe.end = (...words) => end.call(pipe, ...words, () => process.nextTick(busy));
  return child;
};
syncBuiltinESMExports();
