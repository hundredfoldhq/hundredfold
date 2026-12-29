// Surgical edits to config.yaml, and the one place it is written. One implementation
// because there were two — instances/create.ts and scripts/docker-configure.mjs — which
// had drifted on how the result is persisted, leaving config.yaml's permissions dependent
// on which path last touched it. The container no longer patches config.yaml at all.

import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import YAML from "yaml";
import { asWritten, ConfigDocumentError, rewriteConfigText } from "./config-splice.js";
import { parseConfigYaml } from "./config-yaml.js";

export { asWritten, ConfigDocumentError, rewriteConfigText };

export interface ConfigPatchEntry {
  /** Key path into the document, e.g. ["gateway", "host"]. */
  path: (string | number)[];
  /** New value. `undefined` means "leave this key alone" so callers can build the
   *  list unconditionally instead of pushing entries behind ifs. */
  value: unknown;
}

/**
 * Apply `entries` to the config at `configPath`, returning whether anything changed. Only the
 * named keys are edited (config-splice.ts), so a hand-edited, comment-heavy file keeps its
 * shape. No-op entries are skipped.
 */
export function patchConfigFile(configPath: string, entries: ConfigPatchEntry[]): boolean {
  let raw: string;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new ConfigDocumentError(`cannot read ${configPath}: ${(err as Error).message}`, code);
  }
  const { text, changed } = patchedConfigText(raw, entries, configPath);
  if (changed) writeConfigFile(configPath, text);
  else keepToOwner(configPath);
  return changed;
}

/**
 * What `raw` becomes with `entries` applied, and whether that differs, without writing anything, so a caller can check
 * the result before it replaces the file. A key whose parent is present but empty (`calendar:` with nothing under it) is
 * given a mapping to hold it, as an absent parent is.
 */
export function patchedConfigText(raw: string, entries: ConfigPatchEntry[], label = "config.yaml"): { text: string; changed: boolean } {
  const errors = YAML.parseDocument(raw).errors;
  if (errors.length) throw new ConfigDocumentError(`${label} is not valid YAML: ${errors[0]!.message}`);
  // A copy with nothing shared: the loader hands an alias the very object its anchor made.
  const target = (asWritten(parseConfigYaml(raw)) ?? {}) as Record<string, unknown>;
  for (const { path: keys, value } of entries) {
    if (value !== undefined) setAt(target, keys, value);
  }
  const text = rewriteConfigText(raw, target, label);
  return { text, changed: text !== raw };
}

/** A key whose parent is missing, or there with no value, is given a mapping to hold it. */
function setAt(target: Record<string, unknown>, keys: (string | number)[], value: unknown): void {
  let holder: any = target;
  for (const key of keys.slice(0, -1)) holder = holder[key] ??= {};
  holder[keys.at(-1)!] = value;
}

/** Where a write to `file` lands: at the end of its symlinks, whether or not anything is there yet. */
export function linkTarget(file: string): string {
  let current = file;
  for (let hop = 0; hop < 40; hop++) {
    let link: string;
    try {
      link = fs.readlinkSync(current);
    } catch {
      return current;
    }
    current = path.resolve(fs.realpathSync(path.dirname(current)), link);
  }
  throw new ConfigDocumentError(`${file} is a loop of symlinks, so it was not written`, "ELOOP");
}

/** The owner's own permissions, and nobody else's: tokens are kept in this file, and an older setup left it readable by all. */
function modeOf(file: string): number {
  try {
    return fs.statSync(file).mode & 0o700;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return 0o600;
  }
}

/**
 * What `raw` becomes without the top-level `key` and everything under it, or null when it has no such key. Only those
 * lines are cut, so every other line, comment and blank stays byte for byte; where the file's layout does not allow a cut
 * (a one-line flow mapping), the document API rewrites it. Throws `ConfigDocumentError` when the file does not parse, or
 * when it cannot lose the key and still mean the same otherwise (another key aliasing an anchor inside it).
 */
export function textWithoutKey(raw: string, key: string, label = "config.yaml"): string | null {
  const document = YAML.parseDocument(raw);
  if (document.errors.length) {
    throw new ConfigDocumentError(`${label} is not valid YAML: ${document.errors[0].message}`);
  }
  if (!YAML.isMap(document.contents)) return null;
  const keys = document.contents.items.map((pair) => pair.key);
  const index = keys.findIndex((node) => YAML.isScalar(node) && node.value === key);
  if (index < 0) return null;

  const expected = document.toJS() as Record<string, unknown>;
  delete expected[key];
  const cut = cutLines(raw, keys[index], keys[index + 1]);
  if (cut !== null && meansTheSame(cut, expected)) return cut;

  document.deleteIn([key]);
  let rewritten: string | null = null;
  try { rewritten = document.toString({ lineWidth: 0 }); } catch { /* an alias with no anchor left */ }
  if (rewritten === null || !meansTheSame(rewritten, expected)) {
    throw new ConfigDocumentError(`${label}: cannot remove "${key}" without changing what the rest of the file means`);
  }
  return rewritten;
}

/** `raw` without the lines from the one `key` starts to the next key's. Comments at the left margin just above the next
 *  key, and blank lines, belong to what follows and stay. Null when the key does not start its own line. */
function cutLines(raw: string, key: unknown, next: unknown): string | null {
  const offset = (node: unknown) => (node as { range?: [number, number, number] }).range?.[0];
  const lineStart = (at: number) => raw.lastIndexOf("\n", at - 1) + 1;
  const at = offset(key);
  const nextAt = next === undefined ? raw.length : offset(next);
  if (at === undefined || nextAt === undefined || lineStart(at) !== at) return null;
  const end = next === undefined ? raw.length : lineStart(nextAt);
  const lines = raw.slice(at, end).split(/(?<=\n)/);
  while (lines.length > 1 && /^(\s*$|#|\.\.\.|---)/.test(lines[lines.length - 1]!)) lines.pop();
  return raw.slice(0, at) + raw.slice(at + lines.join("").length);
}

function meansTheSame(text: string, expected: Record<string, unknown>): boolean {
  const document = YAML.parseDocument(text);
  try {
    return document.errors.length === 0 && isDeepStrictEqual(document.toJS() ?? {}, expected);
  } catch {
    return false; // an alias with no anchor left
  }
}

/** For a save that had nothing to write: the file is still left to its owner alone. One that belongs to someone else is let be. */
export function keepToOwner(configPath: string): void {
  try {
    if (fs.statSync(configPath).mode & 0o077) fs.chmodSync(configPath, modeOf(configPath));
  } catch (err) {
    if (!["EPERM", "EROFS"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
}

/**
 * The one way config.yaml is written. The running gateway watches the file, so a torn write
 * would be consumed mid-write: the text goes to a temporary file beside the real one, which
 * is then renamed over it. A symlink stays a symlink, and the file is left readable by its owner alone.
 */
export function writeConfigFile(configPath: string, contents: string): void {
  const file = linkTarget(configPath);
  const mode = modeOf(file);
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, contents, { encoding: "utf-8", mode: 0o600 });
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}
