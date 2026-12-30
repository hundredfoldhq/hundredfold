import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { nameAliases } from "../shared/codename.js";
import { resolveHomeIdentity } from "../shared/home.js";
import { readGatewayInfo, recordedByAnotherHome, type GatewayInfo } from "./gateway-info.js";
import { readProcessHundredfoldHome } from "./process-env-home.js";
import { isOwnPidOrThread, isRecordedGatewayRunning } from "./recorded-process.js";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

/** A detached daemon runs `daemon-entry.js`; a foreground gateway is the CLI's own `start`. */
export function isGatewayCommandLine(command: string): boolean {
  if (command.includes("daemon-entry.js")) return true;
  const bins = nameAliases((names) => names.codename).join("|");
  return new RegExp(`(^|[\\\\/\\s])(${bins})(\\.js)?(\\s.*)?\\sstart(\\s|$)`).test(command);
}

/** Empty where it cannot be read, which on Windows is always. */
function commandLineOf(pid: number): string {
  if (process.platform === "win32") return "";
  try {
    if (process.platform === "linux") return fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").replaceAll("\0", " ").trim();
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }).trim();
  } catch {
    return "";
  }
}

/** What a record says of `pid`: another home's gateway, a pid it kept an identity to judge by, or nothing. */
function recordSays(info: GatewayInfo | null, identity: string, pid: number): "another" | "identity" | "nothing" {
  if (info?.pid !== pid) return "nothing";
  // Copied along with that home: its pid is that home's gateway.
  if (recordedByAnotherHome(info, identity)) return "another";
  return Object.keys(info.identities ?? {}).length > 0 ? "identity" : "nothing";
}

/**
 * The home a daemon's environment names. Only a daemon's says which home it serves: it is set as the
 * daemon is started, while a foreground `start` keeps its shell's, whatever `-i` chose. Off Linux it is
 * read from ps, which cuts a path at a space, so there it can confirm a home and never rule one out.
 */
function homeNamedBy(pid: number, command: string, identity: string): "this" | "another" | "unsaid" {
  if (!command.includes("daemon-entry.js")) return "unsaid";
  const owner = readProcessHundredfoldHome(pid);
  if (owner.status !== "found") return "unsaid";
  if (owner.identity === identity) return "this";
  return process.platform === "linux" ? "another" : "unsaid";
}

/** Whether the command and environment of `pid` are those of a gateway of the home `identity`. */
function runsAsGatewayOf(pid: number, identity: string, disowned: boolean): boolean {
  const command = commandLineOf(pid);
  const named = homeNamedBy(pid, command, identity);
  // The record says this number was someone else's. A daemon given it again, after a reboot, has its
  // PID file before its own record: it is taken only when its environment names this home.
  if (disowned) return named === "this";
  return named !== "another" && (command === "" || isGatewayCommandLine(command));
}

function isPidOfAnotherProcess(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && !isOwnPidOrThread(pid);
}

/**
 * Whether `pid`, as the gateway.pid or gateway.json of `home` names it, is a running gateway of that home.
 *
 * The identity gateway.json records for its own pid settles it. Any other pid (there is no record, it
 * holds no identity, or the PID file is ahead of it) has to be a live process of this user's that runs
 * a gateway's command and is not another home's daemon. Where the command cannot be read, the number is taken.
 *
 * `ifUnreadable` is `isRecordedGatewayRunning`'s.
 */
export function isGatewayPidOfHome(home: string, pid: unknown, { ifUnreadable = false } = {}): boolean {
  if (!isPidOfAnotherProcess(pid)) return false;
  const identity = resolveHomeIdentity(home);
  const info = readGatewayInfo(path.join(home, "gateway.json"));
  const says = recordSays(info, identity, pid);
  if (says === "another") return false;
  if (says === "identity" && isRecordedGatewayRunning(info, pid, { ifUnreadable })) return true;
  return isRecordedGatewayRunning(null, pid) && runsAsGatewayOf(pid, identity, says === "identity");
}

function readPidFile(home: string): number | undefined {
  try {
    return Number.parseInt(fs.readFileSync(path.join(home, "gateway.pid"), "utf-8"), 10);
  } catch {
    return undefined;
  }
}

/** Whether a gateway is running at `home`: its PID file or its record names one. */
export function isHomeGatewayRunning(home: string, options: { ifUnreadable?: boolean } = {}): boolean {
  return isGatewayPidOfHome(home, readPidFile(home), options)
    || isGatewayPidOfHome(home, readGatewayInfo(path.join(home, "gateway.json"))?.pid, options);
}
