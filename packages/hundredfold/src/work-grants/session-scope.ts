/**
 * Ending a session's scope, and getting out of one (contracts/host.md, "Units").
 *
 * Stopping a session's scope ends everything in it, a server the agent detached included, and a
 * grant's scope is emptied when its work ends. So Hundredfold's own daemon and restart helper move
 * themselves out of either before they do anything else.
 */
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { CODENAME } from "../shared/codename.js";
import { sessionScopePattern } from "./session-prelude.js";
import { GRANT_ENV, grantUnitNames } from "./types.js";

/** What a session is told about itself, which is not the business of a gateway started from inside it. */
const SESSION_VARIABLES = Object.values(GRANT_ENV);
const WAIT_STEP_MS = 50;
const WAIT_STEPS = 20;

/** The user's bus, which a stripped environment does not name. */
function busEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (env.XDG_RUNTIME_DIR || !process.getuid) return env;
  return { ...env, XDG_RUNTIME_DIR: `/run/user/${process.getuid()}` };
}

/** Ends every scope of one session on this machine. It never fails: a session without one has nothing to end. */
export function stopSessionScopes(
  gateway: string,
  sessionId: string,
  unitPrefix?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (process.platform !== "linux") return Promise.resolve();
  const args = ["--user", "stop", sessionScopePattern(gateway, sessionId, unitPrefix)];
  return new Promise((resolve) => {
    execFile("systemctl", args, { env: busEnv(env), timeout: 15_000 }, () => resolve());
  });
}

/** The session's or grant's scope a `/proc/<pid>/cgroup` text names, or null. */
export function scopeToLeave(cgroup: string, unitPrefix: string = CODENAME): string | null {
  const unit = cgroup.trim().split("/").pop() ?? "";
  const ends = [`${unitPrefix}-session-`, `${unitPrefix}-grant-`].some((start) => unit.startsWith(start));
  return ends && unit.endsWith(".scope") ? unit : null;
}

const ownCgroup = (): string => {
  try {
    return fs.readFileSync("/proc/self/cgroup", "utf-8");
  } catch {
    return "";
  }
};

/** Asks systemd to move this process into `unit`, and waits up to a second to be there. */
function moveTo(unit: string, env: NodeJS.ProcessEnv): void {
  execFileSync("busctl", [
    "--user", "--quiet", "--timeout=2", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
    "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))", unit, "fail",
    "2", "PIDs", "au", "1", String(process.pid), "CollectMode", "s", "inactive-or-failed", "0",
  ], { env: busEnv(env), stdio: "ignore", timeout: 5_000 });
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let step = 0; step < WAIT_STEPS && !ownCgroup().trim().endsWith(`/${unit}`); step++) Atomics.wait(pause, 0, 0, WAIT_STEP_MS);
}

/**
 * For the daemon and the restart helper, first thing: when started from inside a session or a grant,
 * move to a scope of their own with no limit, so that the end of either leaves them running. Returns a
 * line for the log when it could not.
 */
export function leaveSessionScope(unitPrefix: string = CODENAME, env: NodeJS.ProcessEnv = process.env): string | null {
  for (const name of SESSION_VARIABLES) delete env[name];
  const held = process.platform === "linux" ? scopeToLeave(ownCgroup(), unitPrefix) : null;
  if (!held) return null;
  try {
    moveTo(grantUnitNames(unitPrefix).daemonScope(crypto.randomBytes(4).toString("hex")), env);
  } catch (error) {
    return `Could not leave ${held}: this process will be stopped with it (${error instanceof Error ? error.message : String(error)})`;
  }
  return null;
}
