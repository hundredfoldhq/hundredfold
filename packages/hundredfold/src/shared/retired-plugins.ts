// Plugins no longer load: custom apps replace them. An instance that had any is told once, in the log and in Settings.
// Its `plugins:` section leaves config.yaml; the `plugins/` folder is left on disk, since Hundredfold did not write it.

import fs from "node:fs";
import path from "node:path";
import { textWithoutKey, writeConfigAtomic } from "./config-document.js";
import { logger } from "./logger.js";

export const APPS_DOCS_URL = "https://github.com/hundredfoldhq/hundredfold/blob/main/docs/apps.md";

/** Written when plugins are first found, so the notice outlives the config section and a dismissal outlives a restart. */
const noticeFile = (home: string) => path.join(home, "state", "plugins-removed.json");

/**
 * Run at boot, every boot. A `plugins:` section is removed from config.yaml whenever there is one; a config.yaml that
 * cannot be read or parsed is left as it is. Never throws: nothing here is worth stopping a gateway over.
 */
export function retirePlugins(home: string): void {
  const configPath = path.join(home, "config.yaml");
  try {
    let without: string | null = null;
    try {
      without = textWithoutKey(fs.readFileSync(configPath, "utf8"), "plugins", configPath);
    } catch (error) {
      logger.warn(`config.yaml was left as it is: ${(error as Error).message}`);
    }
    // The record first: a crash between the two must not lose the notice along with the section that caused it.
    if (without !== null || holdsAFolder(path.join(home, "plugins"))) recordFound(home);
    if (without !== null) writeConfigAtomic(configPath, without);
  } catch (error) {
    logger.warn(`Could not finish removing plugins: ${(error as Error).message}`);
  }
}

/** Whether `dir` holds a plugin folder. The folder itself proves nothing: earlier versions created it, empty, on every start. */
function holdsAFolder(dir: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()));
}

function recordFound(home: string): void {
  if (fs.existsSync(noticeFile(home))) return;
  writeNotice(home, { dismissed: false });
  logger.warn(`Plugins no longer load: custom apps replace them (${APPS_DOCS_URL}). Any plugins/ folder is left on disk.`);
}

function writeNotice(home: string, notice: { dismissed: boolean }): void {
  const file = noticeFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(notice)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

/** Whether Settings still has the notice to show. */
export function pluginsNoticePending(home: string): boolean {
  try {
    return (JSON.parse(fs.readFileSync(noticeFile(home), "utf8")) as { dismissed?: unknown }).dismissed !== true;
  } catch {
    return false;
  }
}

export function dismissPluginsNotice(home: string): void {
  if (fs.existsSync(noticeFile(home))) writeNotice(home, { dismissed: true });
}
