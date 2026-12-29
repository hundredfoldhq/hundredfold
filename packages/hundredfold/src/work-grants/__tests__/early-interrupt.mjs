// Loaded before a command: forces a Ctrl-C from just before a child is started to be handled only once the child runs.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const { spawn } = childProcess;
childProcess.spawn = (command, ...rest) => {
  if (command !== process.env.EARLY_INTERRUPT_COMMAND) return spawn(command, ...rest);
  process.kill(process.pid, "SIGINT");
  const child = spawn(command, ...rest);
  const busy = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.EARLY_INTERRUPT_BUSY_MS));
  const pipe = child.stdio[3];
  if (!pipe) {
    busy();
    return child;
  }
  // This child begins only once it is told what to do.
  const { end } = pipe;
  pipe.end = (...args) => {
    end.call(pipe, ...args, () => process.nextTick(busy));
    return pipe;
  };
  return child;
};
syncBuiltinESMExports();
