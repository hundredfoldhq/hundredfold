import fs from "node:fs";
import { decidedAppLists } from "../apps/config.js";
import { saveConfigAtomic } from "../shared/config.js";
import { parseConfigYaml } from "../shared/config-yaml.js";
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

function write(change: (apps: AppsConfig) => AppsConfig): boolean {
  const existing = readConfigFile();
  if (!existing) return false;
  saveConfigAtomic({ ...existing, apps: change((existing.apps ?? {}) as AppsConfig) });
  return true;
}

export function writeAppEnabled(id: string, enabled: boolean): boolean {
  return write((apps) => ({ ...apps, ...decidedAppLists(apps, id, enabled) }));
}

export function writeAppSettings(id: string, settings: Record<string, unknown>): boolean {
  return write((apps) => ({ ...apps, settings: { ...(apps.settings as Record<string, unknown> | undefined), [id]: settings } }) as AppsConfig);
}
