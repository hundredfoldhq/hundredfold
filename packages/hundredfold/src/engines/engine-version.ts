import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { resolveBin } from "../shared/resolve-bin.js";

/**
 * The version of the engine binary a process would start from, read each time a held process starts (engines update
 * themselves). `bin --version` is asked only when the file changed: its path, size and modification time are the key.
 */
const known = new Map<string, string>();

export function parseEngineVersion(output: string): string | undefined {
  return /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(output)?.[0];
}

/** The version of `name`'s binary (`override` when the engine config names one), or undefined when it cannot be read. */
export function readEngineVersion(name: "claude" | "opencode", override?: string): string | undefined {
  let bin: string;
  try {
    bin = resolveBin(name, override);
  } catch {
    return undefined;
  }
  let key: string | undefined;
  try {
    const real = fs.realpathSync(bin);
    const stat = fs.statSync(real);
    key = `${real}\0${stat.size}\0${stat.mtimeMs}`;
  } catch {
    // a bare name that does not resolve to a file is asked every time
  }
  const cached = key === undefined ? undefined : known.get(key);
  if (cached) return cached;
  let version: string | undefined;
  try {
    version = parseEngineVersion(execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    version = undefined;
  }
  if (key !== undefined && version) known.set(key, version);
  return version;
}
