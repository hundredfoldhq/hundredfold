import fs from "node:fs";
import { decidedAppLists } from "../apps/config.js";
import { saveConfigAtomic, validateConfigShape } from "../shared/config.js";
import { parseConfigYaml } from "../shared/config-yaml.js";
import { unchangedDuplicates } from "../shared/fallback-chain-load.js";
import { CONFIG_PATH } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";

/** `apps:` in config.yaml, read from and written to the file, so an edit saved since the last reload is not dropped. */

/** The file as an object, or null when it cannot be read as one: rewriting it from nothing would lose the rest. */
function readConfigFile(): Record<string, unknown> | null {
  let loaded: unknown;
  try {
    loaded = parseConfigYaml(fs.readFileSync(CONFIG_PATH, "utf-8"));
  } catch {
    return null;
  }
  return loaded && typeof loaded === "object" && !Array.isArray(loaded) ? (loaded as Record<string, unknown>) : null;
}

type AppsConfig = NonNullable<HundredfoldConfig["apps"]>;

export function readAppsConfig(): AppsConfig {
  return (readConfigFile()?.apps ?? {}) as AppsConfig;
}

/** Why nothing was written: the file could not be read, or the gateway would not load it as it would become. */
export interface ConfigRefusal {
  status: 400 | 500;
  error: string;
}

function write(change: (apps: AppsConfig) => AppsConfig): ConfigRefusal | null {
  const existing = readConfigFile();
  if (!existing) return { status: 500, error: "config.yaml could not be read as a config object; refusing to rewrite it" };
  const next = { ...existing, apps: change((existing.apps ?? {}) as AppsConfig) };
  // A setting can clash with the rest of the file (a `${NAME}` that an engine account keeps to itself), and a file the
  // loader refuses stops the gateway from starting again.
  const problems = validateConfigShape(next, { tolerateDuplicates: unchangedDuplicates(existing) });
  if (problems.length > 0) return { status: 400, error: `Invalid config: ${problems.join("; ")}` };
  saveConfigAtomic(next);
  return null;
}

export function writeAppEnabled(id: string, enabled: boolean): ConfigRefusal | null {
  return write((apps) => ({ ...apps, ...decidedAppLists(apps, id, enabled) }));
}

export function writeAppSettings(id: string, settings: Record<string, unknown>): ConfigRefusal | null {
  return write((apps) => ({ ...apps, settings: { ...(apps.settings as Record<string, unknown> | undefined), [id]: settings } }) as AppsConfig);
}
