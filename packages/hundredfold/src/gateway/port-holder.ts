import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadInstances, type Instance } from "../instances/directory.js";
import { resolveHomeIdentity } from "../shared/paths.js";
import { readGatewayInfo } from "./gateway-info.js";
import { isGatewayCommandLine } from "./home-gateway.js";
import type { ProcessHundredfoldHomeLookup } from "./process-home.js";

/** What holds a port this home may not take: another instance's gateway, or some other program. */
export type PortHolder =
  | { kind: "instance"; home: string; name?: string }
  | { kind: "program"; pid: number; command?: string }
  /** Neither its command line nor its environment could be read (Windows), so which of the two it is stays unsaid. */
  | { kind: "unidentified"; pid: number };

export interface ListenerEvidence {
  pid: number;
  port: number;
  /** What the listener's own environment says about its home. */
  env: ProcessHundredfoldHomeLookup;
  /** The home named by this home's gateway.json when it records this very listener: a copy of that gateway's home. */
  copiedFrom?: string;
}

/** Host inspection, replaceable so the decision can be tested without processes. */
export interface HolderProbes {
  instances: () => Instance[];
  commandLine: (pid: number) => string;
  processName: (pid: number) => string;
}

export { isGatewayCommandLine };

export function psField(pid: number, field: "command" | "comm"): string {
  if (process.platform === "win32") return "";
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", `${field}=`], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** The executable's name. Linux's `comm` is a thread's name, which node sets to `MainThread`; macOS's is the path. */
export function executableName(pid: number): string {
  try {
    return path.basename(fs.readlinkSync(`/proc/${pid}/exe`)).replace(/ \(deleted\)$/, "");
  } catch {
    const comm = path.basename(psField(pid, "comm"));
    return comm === "MainThread" ? "" : comm;
  }
}

const HOST_PROBES: HolderProbes = {
  instances: () => loadInstances(),
  commandLine: (pid) => psField(pid, "command"),
  processName: executableName,
};

/** Whether `home`'s own gateway.json says this listener is its gateway. */
export function recordsListener(home: string, { pid, port }: Pick<ListenerEvidence, "pid" | "port">): boolean {
  const info = readGatewayInfo(path.join(home, "gateway.json"));
  if (info?.pid !== pid || info.port !== port) return false;
  return typeof info.home !== "string" || info.home === resolveHomeIdentity(home);
}

function registeredInstances(probes: HolderProbes): Instance[] {
  try {
    return probes.instances();
  } catch {
    return []; // An unreadable registry costs the name, never the refusal it decorates.
  }
}

function instanceHolder(home: string, instances: Instance[]): PortHolder {
  const identity = resolveHomeIdentity(home);
  const known = instances.find((instance) => resolveHomeIdentity(instance.home) === identity);
  return { kind: "instance", home, ...(known ? { name: known.name } : {}) };
}

/** The home a listener's environment names, when it is that home's gateway and not merely something started under it. */
function inheritedHome(home: string, gateway: boolean, evidence: ListenerEvidence): string | undefined {
  return gateway || recordsListener(home, evidence) ? home : undefined;
}

/**
 * Name the holder of a port that is not this home's. An environment naming a home is not
 * enough on its own: everything an instance's agents start inherits it, so a dev server
 * one of them left running would pass for that instance's gateway.
 */
export function describePortHolder(evidence: ListenerEvidence, probes: HolderProbes = HOST_PROBES): PortHolder {
  const { pid, env, copiedFrom } = evidence;
  const instances = registeredInstances(probes);
  // A foreground gateway carries no home in its environment; its own record still names it.
  const registered = instances.find((instance) => recordsListener(instance.home, evidence));
  if (registered) return { kind: "instance", home: registered.home, name: registered.name };
  const commandLine = probes.commandLine(pid);
  const gateway = isGatewayCommandLine(commandLine);
  const home = env.status === "found" ? inheritedHome(env.hundredfoldHome, gateway, evidence) : copiedFrom;
  if (home) return instanceHolder(home, instances);
  if (env.status !== "found" && gateway) return { kind: "instance", home: "unknown" };
  if (env.status !== "found" && !commandLine) return { kind: "unidentified", pid };
  const command = probes.processName(pid);
  return { kind: "program", pid, ...(command ? { command } : {}) };
}

export function formatPortHeldError(port: number, holder: PortHolder, configPath: string): string {
  const remedy = `give this instance its own port (hundredfold setup --port <port>, or edit ${configPath})`;
  if (holder.kind === "unidentified") {
    return `port ${port} is in use by pid ${holder.pid}, and what that is could not be read on this system; ${remedy}, or stop it. If it is another hundredfold instance, --take-port stops it and takes its port.`;
  }
  if (holder.kind === "program") {
    const who = [holder.command, `pid ${holder.pid}`].filter(Boolean).join(", ");
    return `port ${port} is in use by another program (${who}), not by a hundredfold instance; ${remedy}, or stop that program.`;
  }
  const name = holder.name ? ` "${holder.name}"` : "";
  return `port ${port} is owned by another hundredfold instance${name} (HUNDREDFOLD_HOME=${holder.home}); ${remedy}. --take-port would stop that instance and take its port.`;
}

/** The holder carries this home and is not shown to be its gateway, so it is nobody else's to name. */
export function formatOwnHomeHeldError(port: number, pid: number, configPath: string): string {
  return `port ${port} is in use by pid ${pid}, which names this instance's home but is not shown to be its gateway (it may be one still shutting down); stop it, or give this instance its own port (hundredfold setup --port <port>, or edit ${configPath}). --take-port stops it.`;
}

/** The port lookup itself failed, so there is nothing to name. */
export function formatPortUncheckedError(port: number): string {
  const tool = process.platform === "win32" ? "netstat" : "lsof";
  return `could not check what is listening on port ${port} (${tool} did not answer; is it installed?). --take-port skips this check.`;
}
