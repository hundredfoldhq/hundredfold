// A stand-in for the operator's external command: runs the work it is given, as a remote runner would.
import { spawn } from "node:child_process";
import fs from "node:fs";

const [bin, ...args] = process.argv.slice(2);
if (process.env.STAND_IN_LOG) fs.appendFileSync(process.env.STAND_IN_LOG, `${JSON.stringify([bin, ...args])}\n`);
const child = spawn(bin, args, { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (signal === "SIGINT" && process.env.STAND_IN_IGNORES_INT) return;
    child.kill(signal);
  });
}
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
