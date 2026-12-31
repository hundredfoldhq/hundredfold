import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { envAliases } from "../shared/codename-env.js";
import { resolveHomeIdentity } from "../shared/home.js";
import { LEGACY_ENV_PREFIXES } from "../shared/legacy/names.js";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

export type ProcessHundredfoldHomeLookup =
  | { status: "found"; hundredfoldHome: string; identity: string }
  | { status: "none" }
  | { status: "unknown" };

type ProcessEnv = ReadonlyMap<string, string>;

/** Undefined where it cannot be read. */
function readProcessEnv(pid: number): ProcessEnv | undefined {
  if (process.platform === "win32") return undefined;
  try {
    const procEnvPath = `/proc/${pid}/environ`;
    if (fs.existsSync(procEnvPath)) return parseEnvEntries(fs.readFileSync(procEnvPath, "utf-8").split("\0"));
    const output = execFileSync("ps", ["eww", "-p", String(pid), "-o", "command="], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000,
    });
    return parseEnvEntries(output.split(/\s+/));
  } catch {
    return undefined;
  }
}

function parseEnvEntries(entries: string[]): ProcessEnv {
  return new Map(entries.flatMap((entry) => {
    const separator = entry.indexOf("=");
    return separator < 0 ? [] : [[entry.slice(0, separator), entry.slice(separator + 1)] as const];
  }));
}

export function readProcessHundredfoldHome(pid: number): ProcessHundredfoldHomeLookup {
  const env = readProcessEnv(pid);
  if (!env) return { status: "unknown" };
  // A process an older build started names its home under that build's codename; the current name wins.
  const firstOf = (names: string[]): string | undefined => names.map((name) => env.get(name)).find((value) => value !== undefined);
  const hundredfoldHome = firstOf(envAliases("HOME"));
  const identity = firstOf(envAliases("HOME_IDENTITY"));
  if (hundredfoldHome || identity) {
    const publicHome = hundredfoldHome ?? identity!;
    return { status: "found", hundredfoldHome: publicHome, identity: identity ?? resolveHomeIdentity(publicHome) };
  }
  return { status: "none" };
}

/**
 * Every home the environment of `pid` names, under any name a build has read it by. An older build's
 * daemon started from inside a session sets its own names and inherits the session's under the current
 * ones, so which of them it serves is not told by the names alone.
 */
export function homesNamedByProcess(pid: number): string[] {
  const env = readProcessEnv(pid);
  if (!env) return [];
  const names = ["HOME", "HOME_IDENTITY"].flatMap((suffix) => [...envAliases(suffix), ...LEGACY_ENV_PREFIXES.map((prefix) => `${prefix}_${suffix}`)]);
  const homes = names.map((name) => env.get(name)).filter((value) => value !== undefined && value !== "") as string[];
  return [...new Set(homes.map(resolveHomeIdentity))];
}

/**
 * The home a detached daemon was started to serve. Every build's daemon sets the older name, and an older build's
 * only that one while inheriting the current one, so the older name decides where both are there. A caller
 * asking what cannot be ruled out takes every home instead, from `homesNamedByProcess`.
 */
export function homeSetForDaemon(pid: number): string | undefined {
  const env = readProcessEnv(pid);
  if (!env) return undefined;
  return envAliases("HOME").reverse().map((name) => env.get(name)).find((value) => value !== undefined && value !== "");
}
