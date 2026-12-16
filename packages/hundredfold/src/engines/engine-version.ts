import { execFileSync } from "node:child_process";
import { resolveBin } from "../shared/resolve-bin.js";

/**
 * The version of the engine binary a process would start from, read each time a held process starts: engines update
 * themselves, and a wrapper or a link in front of one can be pointed at another version without a change to itself, so
 * what `bin --version` says is not remembered.
 */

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
  let version: string | undefined;
  try {
    version = parseEngineVersion(execFileSync(bin, ["--version"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    version = undefined;
  }
  return version;
}
