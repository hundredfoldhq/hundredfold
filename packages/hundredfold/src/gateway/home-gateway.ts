import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { nameAliases } from "../shared/codename.js";
import { resolveHomeIdentity } from "../shared/home.js";
import { readGatewayInfo, recordedByAnotherHome, type GatewayInfo } from "./gateway-info.js";
import { pidListensOn } from "./pid-listens.js";
import { homeSetForDaemon, homesNamedByProcess } from "./process-env-home.js";
import { isOwnPidOrThread, isRecordedGatewayRunning, isRecordedProcess } from "./recorded-process.js";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

/**
 * A detached daemon runs `daemon-entry.js`; a foreground gateway is the CLI's own `start`, under its own
 * name, an older build's, or the forwarder the package installs under the older one.
 */
export function isGatewayCommandLine(command: string): boolean {
  if (command.includes("daemon-entry.js")) return true;
  const bins = [...nameAliases((names) => names.codename), "legacy-forwarder"].join("|");
  return new RegExp(`(^|[\\\\/\\s])(${bins})(\\.[jt]s)?(\\s.*)?\\sstart(\\s|$)`).test(command);
}

/** Undefined where it cannot be read, which on Windows is always. A process that has ended but is not yet collected reads empty. */
function commandLineOf(pid: number): string | undefined {
  if (process.platform === "win32") return undefined;
  try {
    if (process.platform === "linux") return fs.readFileSync(`/proc/${pid}/cmdline`, "utf-8").replaceAll("\0", " ").trim();
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 1_000 }).trim();
  } catch {
    return undefined;
  }
}

/** What a record says of `pid`: another home's gateway, an identity to judge it by, or nothing. */
function recordSays(info: GatewayInfo | null, identity: string, pid: number): "another" | "identity" | "nothing" {
  if (info?.pid !== pid) return "nothing";
  // Copied along with that home: its pid is that home's gateway.
  if (recordedByAnotherHome(info, identity)) return "another";
  return info.identities?.[pid] === undefined ? "nothing" : "identity";
}

/**
 * The home a daemon's environment names. Only a daemon's says which home it serves: it is set as the
 * daemon is started, while a foreground `start` keeps its shell's, whatever `-i` chose. Off Linux it is
 * read from ps, which cuts a path at a space, so there it can confirm a home and never rule one out.
 */
function homeNamedBy(pid: number, command: string | undefined, identity: string): "this" | "another" | "unsaid" {
  if (!command?.includes("daemon-entry.js")) return "unsaid";
  const homes = homesNamedByProcess(pid);
  if (homes.includes(identity)) return "this";
  return homes.length > 0 && process.platform === "linux" ? "another" : "unsaid";
}

/** A live process, and the home it may be the gateway of. */
interface Candidate {
  pid: number;
  identity: string;
  info: GatewayInfo | null;
  recordFile: string;
  ifUnreadable: boolean;
}

/** How long a gateway may take from writing its record to listening on the port in it. */
const BOOT_MS = 2 * 60_000;

function writtenWithin(file: string, ms: number): boolean {
  try {
    return Date.now() - fs.statSync(file).mtimeMs < ms;
  } catch {
    return false;
  }
}

/**
 * Whether the port shows that the process the record names is still the gateway. Holding the recorded
 * port does, whatever its command looks like. Where neither the command nor the port says so, a process
 * whose command cannot be read still counts until the record is older than a gateway takes to start.
 */
function portShowsGateway(candidate: Candidate, unreadable: boolean): boolean {
  const { pid, info, recordFile, ifUnreadable } = candidate;
  const listens = typeof info?.port === "number" ? pidListensOn(pid, info.port) : undefined;
  if (listens === undefined && ifUnreadable) return true;
  return listens === true || (unreadable && writtenWithin(recordFile, BOOT_MS));
}

/** Whether a live process is a gateway of the home, by its command, its environment and the port it holds. */
function runsAsGateway(candidate: Candidate, disowned: boolean): boolean {
  const { pid, identity, info } = candidate;
  const command = commandLineOf(pid);
  const named = homeNamedBy(pid, command, identity);
  // The record says this number was someone else's. A daemon given it again, after a reboot, has its
  // PID file before its own record: it is taken only when its environment names this home.
  if (disowned) return named === "this";
  // An empty command is a process that has ended, whose port cannot be read either.
  if (named === "another" || command === "") return false;
  if (command !== undefined && isGatewayCommandLine(command)) return true;
  // Only the PID file names it: a daemon that has no record yet, or has withdrawn it to shut down.
  if (info?.pid !== pid) return command === undefined;
  return portShowsGateway(candidate, command === undefined);
}

function isPidOfAnotherProcess(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && !isOwnPidOrThread(pid);
}

/**
 * Whether `pid`, as the gateway.pid or gateway.json of `home` names it, is a running gateway of that home.
 *
 * The identity gateway.json records for its own pid settles it. Any other pid (there is no record, it
 * holds no identity, as an older build's does not, or the PID file is ahead of it) has to be a live
 * process that runs a gateway's command, or holds the port the record gives, and is not another home's
 * daemon. A command that cannot be read is no evidence against it: the PID file's number is then taken,
 * and the record's has to hold the port.
 *
 * `ifUnreadable` is for a caller that moves, rewrites or deletes the home on a "no": a live process
 * counts where the port it holds cannot be read, and another user's is judged like one of this user's.
 */
export function isGatewayPidOfHome(home: string, pid: unknown, { ifUnreadable = false } = {}): boolean {
  if (!isPidOfAnotherProcess(pid)) return false;
  const identity = resolveHomeIdentity(home);
  const recordFile = path.join(home, "gateway.json");
  const info = readGatewayInfo(recordFile);
  const says = recordSays(info, identity, pid);
  if (says === "another") return false;
  if (says === "identity" && isRecordedGatewayRunning(info, pid, { ifUnreadable })) return true;
  return isRecordedGatewayRunning(null, pid, { ifUnreadable })
    && runsAsGateway({ pid, identity, info, recordFile, ifUnreadable }, says === "identity");
}

/** The home `pid` serves, when it is a daemon whose environment can be read. */
export function homeServedByDaemon(pid: number): string | undefined {
  return commandLineOf(pid)?.includes("daemon-entry.js") ? homeSetForDaemon(pid) : undefined;
}

/** Whether a daemon's environment settles that it serves the home, or that it serves another. */
function daemonServes(pid: number, identity: string): boolean | undefined {
  const served = homeServedByDaemon(pid);
  if (served === undefined) return undefined;
  if (resolveHomeIdentity(served) === identity) return true;
  // Off Linux the environment is read from ps, which cuts a path at a space: it cannot rule a home out there.
  return process.platform === "linux" ? false : undefined;
}

/** For a record that keeps no identity for its pid, as an older build's and one written on Windows do not. */
function holdsRecordedPort(record: GatewayInfo, pid: number, identity: string): boolean {
  if (record.identities?.[pid] !== undefined || typeof record.port !== "number") return false;
  // A record too old to say which home wrote it may be a copy, so an environment naming another home wins.
  if (record.home === undefined) {
    const homes = homesNamedByProcess(pid);
    if (homes.length > 0 && !homes.includes(identity)) return false;
  }
  return pidListensOn(pid, record.port) === true;
}

/**
 * Whether `pid` is shown to be the gateway of `home`, for a caller about to signal it, or to report whatever
 * holds a port as that gateway. `isGatewayPidOfHome` also counts what only cannot be ruled out.
 *
 * The identity the home's record keeps for its own pid settles it. Failing that, a daemon's environment says
 * which one home it serves. Where that says nothing, as for a foreground gateway and for every process on
 * Windows, the record has to name the pid and the pid has to hold the recorded port.
 */
export function isShownGatewayOfHome(home: string, pid: unknown): boolean {
  if (!isPidOfAnotherProcess(pid)) return false;
  const identity = resolveHomeIdentity(home);
  const info = readGatewayInfo(path.join(home, "gateway.json"));
  const record = info?.pid === pid && !recordedByAnotherHome(info, identity) ? info : null;
  if (isRecordedProcess(record, pid)) return true;
  return daemonServes(pid, identity) ?? (record !== null && holdsRecordedPort(record, pid, identity));
}

/**
 * The processes shown to be the gateway of `home`, whatever port each listens on. A detached one is named by
 * the PID file and by gateway.json, a foreground one by gateway.json alone.
 */
export function shownGatewaysOf(home: string): number[] {
  const named = [readPidFile(home), readGatewayInfo(path.join(home, "gateway.json"))?.pid];
  return [...new Set(named)].filter((pid): pid is number => isShownGatewayOfHome(home, pid));
}

/** The number in the PID file: undefined with no file to read, NaN when it holds none. */
export function readPidFile(home: string): number | undefined {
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
