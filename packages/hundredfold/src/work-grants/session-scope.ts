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

/** `list` says which of some units are loaded; `stop` ends those, and waits for it. */
export type UnitsQuestion = "list" | "stop";

/**
 * `sh` for a {@link UnitsQuestion}, given it and the unit names as arguments. A host with no systemd has none of them.
 * Exits other than 0 when the question could not be asked, or a unit could not be ended.
 */
export const UNITS_SCRIPT = `
question=$1; shift
command -v systemctl >/dev/null 2>&1 || exit 0
export XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
listed=$(systemctl --user list-units --all --plain --no-legend "$@") || exit 1
loaded=$(printf '%s\\n' "$listed" | cut -d' ' -f1)
[ -n "$loaded" ] || exit 0
printf '%s\\n' "$loaded"
[ "$question" = list ] || systemctl --user stop $loaded
`;

/** The unit names {@link UNITS_SCRIPT} printed. */
export const unitsSaid = (stdout: string): string[] => stdout.split("\n").filter(Boolean);

/** Asks this machine about units, by name: which are loaded. Rejects when it could not be asked, or do it. */
export function askLocalUnits(question: UnitsQuestion, units: readonly string[]): Promise<string[]> {
  if (process.platform !== "linux" || units.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    execFile("/bin/sh", ["-c", UNITS_SCRIPT, "sh", question, ...units], { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || (error.killed ? "it took too long" : `exit ${error.code}`)));
      else resolve(unitsSaid(stdout));
    });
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
