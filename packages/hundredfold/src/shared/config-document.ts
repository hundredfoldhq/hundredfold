// Surgical edits to config.yaml, through the YAML document API. One implementation
// because there were two — instances/create.ts and scripts/docker-configure.mjs — which
// had drifted on how the result is persisted, leaving config.yaml's permissions dependent
// on which path last touched it. The container no longer patches config.yaml at all.

import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";

export interface ConfigPatchEntry {
  /** Key path into the document, e.g. ["gateway", "host"]. */
  path: (string | number)[];
  /** New value. `undefined` means "leave this key alone" so callers can build the
   *  list unconditionally instead of pushing entries behind ifs. */
  value: unknown;
}

/** Distinguishable from a programming error so callers can report it to the operator
 *  rather than crash. `code` carries the fs errno when the read is what failed, which
 *  is how a caller tells "no config yet" (ENOENT) from "cannot read it" (EACCES). */
export class ConfigDocumentError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ConfigDocumentError";
    this.code = code;
  }
}

/**
 * Apply `entries` to the config at `configPath`, returning whether anything changed. The
 * document API rather than parse/dump, which would reformat a hand-edited, comment-heavy
 * file to change one key. No-op entries are skipped and writes are atomic and 0600: the
 * running gateway watches this file, and the auth token lives beside these keys.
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
  if (changed) writeConfigAtomic(configPath, text);
  return changed;
}

/**
 * What `raw` becomes with `entries` applied, and whether that differs, without writing anything, so a caller can check
 * the result before it replaces the file. A key whose parent is present but empty (`calendar:` with nothing under it) is
 * given a mapping to hold it, as an absent parent is.
 */
export function patchedConfigText(raw: string, entries: ConfigPatchEntry[], label = "config.yaml"): { text: string; changed: boolean } {
  const document = YAML.parseDocument(raw);
  if (document.errors.length) {
    throw new ConfigDocumentError(`${label} is not valid YAML: ${document.errors[0].message}`);
  }

  let changed = false;
  for (const { path, value } of entries) {
    if (value === undefined) continue;
    if (document.getIn(path) === value) continue;
    fillEmptyParents(document, path);
    setKeepingComments(document, path, value);
    changed = true;
  }
  return { text: changed ? withLineEndsOf(raw, document.toString({ lineWidth: 0 })) : raw, changed };
}

/** The document API writes LF. A file whose lines all end in CRLF stays that way. */
function withLineEndsOf(raw: string, text: string): string {
  return raw.includes("\r\n") && !/(?<!\r)\n/.test(raw) ? text.replace(/\r?\n/g, "\r\n") : text;
}

/**
 * `setIn`, except that the comments of an empty value (`key:` with only comments under it, or `key: [] # why`) move to what
 * takes its place. The parser hangs them on the empty value, and `setIn` would drop them with it.
 */
function setKeepingComments(document: YAML.Document, path: (string | number)[], value: unknown): void {
  const old = document.getIn(path, true);
  const empty = (YAML.isScalar(old) && old.value === null) || (YAML.isCollection(old) && old.items.length === 0);
  if (!empty || value === null || typeof value !== "object") {
    document.setIn(path, value);
    return;
  }
  // A node and not the plain value: the next entry may have to step through it.
  const node = document.createNode(value) as YAML.Node;
  const comments = [old.commentBefore, old.comment].filter((comment) => comment != null);
  if (comments.length > 0) node.commentBefore = comments.join("\n");
  document.setIn(path, node);
}

/** `setIn` cannot step through a key that is there with no value; a mapping takes its place. */
function fillEmptyParents(document: YAML.Document, path: (string | number)[]): void {
  for (let depth = 1; depth < path.length; depth++) {
    const parent = path.slice(0, depth);
    const node = document.getIn(parent, true);
    if (YAML.isScalar(node) && node.value === null) setKeepingComments(document, parent, {});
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

export function writeConfigAtomic(configPath: string, contents: string): void {
  const tmp = `${configPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  fs.renameSync(tmp, configPath);
  // rename carries the temp file's mode, but if the destination already existed with
  // broader permissions some filesystems keep the old inode's — be explicit.
  fs.chmodSync(configPath, 0o600);
}
