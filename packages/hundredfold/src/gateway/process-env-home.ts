import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { envAliases } from "../shared/codename-env.js";
import { resolveHomeIdentity } from "../shared/home.js";

// The home rename loads this before the home is settled: nothing here may load shared/paths.

export type ProcessHundredfoldHomeLookup =
  | { status: "found"; hundredfoldHome: string; identity: string }
  | { status: "none" }
  | { status: "unknown" };

export function readProcessHundredfoldHome(pid: number): ProcessHundredfoldHomeLookup {
  if (process.platform === "win32") return { status: "unknown" };

  const procEnvPath = `/proc/${pid}/environ`;
  if (fs.existsSync(procEnvPath)) {
    try {
      const raw = fs.readFileSync(procEnvPath, "utf-8");
      return hundredfoldHomeFromEnvEntries(raw.split("\0"));
    } catch {
      return { status: "unknown" };
    }
  }

  try {
    const output = execFileSync("ps", ["eww", "-p", String(pid), "-o", "command="], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_000,
    });
    return hundredfoldHomeFromEnvEntries(output.split(/\s+/));
  } catch {
    return { status: "unknown" };
  }
}

function hundredfoldHomeFromEnvEntries(entries: string[]): ProcessHundredfoldHomeLookup {
  // A process an older build started names its home under that build's codename; the current name wins.
  const pairs = new Map(entries.flatMap((entry) => {
    const separator = entry.indexOf("=");
    return separator < 0 ? [] : [[entry.slice(0, separator), entry.slice(separator + 1)] as const];
  }));
  const firstOf = (names: string[]): string | undefined => names.map((name) => pairs.get(name)).find((value) => value !== undefined);
  const hundredfoldHome = firstOf(envAliases("HOME"));
  const identity = firstOf(envAliases("HOME_IDENTITY"));
  if (hundredfoldHome || identity) {
    const publicHome = hundredfoldHome ?? identity!;
    return { status: "found", hundredfoldHome: publicHome, identity: identity ?? resolveHomeIdentity(publicHome) };
  }
  return { status: "none" };
}
