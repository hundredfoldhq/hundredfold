import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LEGACY_NAMES } from "../../../shared/codename.js";
import { envName, setEnv } from "../../../shared/codename-env.js";
import { resolveHomeIdentity } from "../../../shared/home.js";

const IDLE = "setInterval(() => {}, 1000);";
const LISTENING = 'require("node:net").createServer().listen(0, "127.0.0.1", function () { console.log(this.address().port); });';
const children: ChildProcess[] = [];

async function start(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(process.execPath, args, { env, stdio: "ignore" });
  children.push(child);
  await once(child, "spawn");
  return child.pid!;
}

function scriptNamed(name: string, code = IDLE): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stand-in-")), name);
  fs.writeFileSync(file, code);
  return file;
}

/** A live process that passes for the daemon of `home`: its command runs a daemon-entry.js and its environment names the home. */
export function startStandInGateway(home: string): Promise<number> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  setEnv(env, "HOME", home);
  setEnv(env, "HOME_IDENTITY", resolveHomeIdentity(home));
  return start([scriptNamed("daemon-entry.js")], env);
}

/**
 * A live process that passes for a foreground `-i other start`: its environment is the launching
 * shell's, which names `shellHome` whichever home the command serves.
 */
export function startStandInForeground(shellHome: string): Promise<number> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  setEnv(env, "HOME", shellHome);
  return start([scriptNamed("hundredfold.js"), "-i", "other", "start"], env);
}

/** A foreground gateway started by the older command name: npm and pnpm shims run the forwarder's own path. */
export function startStandInForwarder(): Promise<number> {
  return start([scriptNamed("legacy-forwarder.js"), "start"], { PATH: process.env.PATH ?? "" });
}

/** The environment an older build's daemon has when started from inside a session of `sessionHome`: its own names, and the current ones inherited. */
export function olderDaemonEnv(home: string, sessionHome: string): NodeJS.ProcessEnv {
  return {
    [envName("HOME")]: sessionHome,
    [envName("HOME_IDENTITY")]: resolveHomeIdentity(sessionHome),
    [envName("HOME", LEGACY_NAMES)]: home,
  };
}

export function startStandInOlderDaemon(home: string, sessionHome: string): Promise<number> {
  return start([scriptNamed("daemon-entry.js")], { PATH: process.env.PATH ?? "", ...olderDaemonEnv(home, sessionHome) });
}

async function listening(args: string[], env: NodeJS.ProcessEnv): Promise<{ pid: number; port: number }> {
  const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  const [printed] = await once(child.stdout, "data");
  return { pid: child.pid!, port: Number(String(printed)) };
}

/** A gateway that listens, on a port of its own: a detached daemon, or a foreground `start`. `env` is all it has beside PATH. */
export function startListeningGateway(shape: "daemon" | "foreground", env: NodeJS.ProcessEnv = {}): Promise<{ pid: number; port: number }> {
  return listening(shape === "daemon" ? [scriptNamed("daemon-entry.js", LISTENING)] : [scriptNamed("hundredfold.js", LISTENING), "start"], env);
}

/** A child that has ended under a parent that never collects it. */
export async function startZombie(): Promise<number> {
  const child = spawn("sh", ["-c", "sleep 0 & echo $!; exec sleep 600"], { stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  const [printed] = await once(child.stdout, "data");
  const pid = Number(String(printed));
  while (!fs.readFileSync(`/proc/${pid}/stat`, "utf-8").includes(") Z ")) await new Promise((resolve) => setTimeout(resolve, 10));
  return pid;
}

/** A live process that listens on a port of its own and whose command says nothing of a gateway. */
export function startListener(env: NodeJS.ProcessEnv = {}): Promise<{ pid: number; port: number }> {
  return listening(["-e", LISTENING], env);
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
