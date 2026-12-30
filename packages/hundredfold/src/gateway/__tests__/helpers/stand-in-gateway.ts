import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setEnv } from "../../../shared/codename-env.js";
import { resolveHomeIdentity } from "../../../shared/home.js";

const IDLE = "setInterval(() => {}, 1000);";
const children: ChildProcess[] = [];

async function start(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(process.execPath, args, { env, stdio: "ignore" });
  children.push(child);
  await once(child, "spawn");
  return child.pid!;
}

/** A live process that passes for the daemon of `home`: its command runs a daemon-entry.js and its environment names the home. */
export function startStandInGateway(home: string): Promise<number> {
  const entry = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stand-in-")), "daemon-entry.js");
  fs.writeFileSync(entry, IDLE);
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  setEnv(env, "HOME", home);
  setEnv(env, "HOME_IDENTITY", resolveHomeIdentity(home));
  return start([entry], env);
}

/**
 * A live process that passes for a foreground `-i other start`: its environment is the launching
 * shell's, which names `shellHome` whichever home the command serves.
 */
export function startStandInForeground(shellHome: string): Promise<number> {
  const entry = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stand-in-")), "hundredfold.js");
  fs.writeFileSync(entry, IDLE);
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  setEnv(env, "HOME", shellHome);
  return start([entry, "-i", "other", "start"], env);
}

/** A live process that is no gateway: what holds a dead gateway's number after a reboot. */
export function startStranger(): Promise<number> {
  return start(["-e", IDLE], { PATH: process.env.PATH ?? "" });
}

export async function stopStandIns(): Promise<void> {
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }));
}
