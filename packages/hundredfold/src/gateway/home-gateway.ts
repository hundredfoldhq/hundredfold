import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { nameAliases } from "../shared/codename.js";
import { resolveHomeIdentity } from "../shared/home.js";
import { readGatewayInfo, recordedByAnotherHome } from "./gateway-info.js";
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

/**
 * Whether `pid`, as the gateway.pid or gateway.json of `home` names it, is a running gateway of that home.
 *
 * The identity gateway.json records for its own pid settles it. Any other pid (there is no record, it
 * holds no identity, or the PID file is ahead of it) has to be a live process of this user's that runs
 * a gateway's command and names no other home. Where the command cannot be read, the number is taken.
 *
 * `ifUnreadable` is `isRecordedGatewayRunning`'s.
 */
export function isGatewayPidOfHome(home: string, pid: unknown, { ifUnreadable = false } = {}): boolean {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || isOwnPidOrThread(pid)) return false;
  const identity = resolveHomeIdentity(home);
  let info = readGatewayInfo(path.join(home, "gateway.json"));
  if (recordedByAnotherHome(info, identity)) {
    // Copied along with that home: its pid is that home's gateway, and it vouches for no other.
    if (info?.pid === pid) return false;
    info = null;
  }
  const recorded = info?.pid === pid && Object.keys(info.identities ?? {}).length > 0;
  if (recorded && isRecordedGatewayRunning(info, pid, { ifUnreadable })) return true;
  if (!isRecordedGatewayRunning(null, pid)) return false;
  const owner = readProcessHundredfoldHome(pid);
  if (owner.status === "found" && owner.identity !== identity) return false;
  const command = commandLineOf(pid);
  // The record says this number was someone else's. A daemon given it again, after a reboot, has its
  // PID file before its own record: it is taken only when both its command and its home say so.
  if (recorded) return owner.status === "found" && isGatewayCommandLine(command);
  return command === "" || isGatewayCommandLine(command);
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
