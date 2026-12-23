import { isDeepStrictEqual } from "node:util";
import YAML from "yaml";
import { invalid } from "../request.js";
import { DEFAULT_RUN_SETTINGS, inspectConfig, lineAfter, splitConfig, type ConfigIssue, type ConfigParts } from "./config.js";

/**
 * Changing single settings in a config file someone else also edits by hand (call C35): its comments, its unknown
 * keys and its rules stay. The edit goes through the YAML document API, as config.yaml's do (shared/config-document.ts),
 * and is then read back with the file's own parser: unless everything else came back the same, there is no edit.
 */

type Obj = Record<string, unknown>;
interface Leaf { path: string[]; value: unknown }

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);

/** The settings the form owns are the ones there are; what each may be is the file parser's to say. */
const FORM_SETTINGS = DEFAULT_RUN_SETTINGS as unknown as Readonly<Obj>;

/** The leaves of one setting: a nested mapping is changed key by key, so a key left out of `set` stays as it is. */
function leavesOf(key: string, value: unknown): Leaf[] {
  if (!Object.hasOwn(FORM_SETTINGS, key)) throw invalid(`set.${key} is not a setting the form can change`);
  const nested = FORM_SETTINGS[key];
  if (!isObject(nested)) return [{ path: [key], value }];
  if (!isObject(value)) throw invalid(`set.${key} must be an object`);
  return Object.entries(value).map(([inner, innerValue]) => {
    if (!Object.hasOwn(nested, inner)) throw invalid(`set.${key}.${inner} is not a setting the form can change`);
    return { path: [key, inner], value: innerValue };
  });
}

/** A setting inside another may be named by its whole name, `runs.enabled`, as the file's own problems and the docs name it. */
function nested(set: Obj): Obj {
  const out: Obj = {};
  for (const [name, value] of Object.entries(set)) {
    const [key, inner, ...more] = name.split(".");
    if (inner === undefined) out[name] = value;
    else if (more.length > 0 || !key) throw invalid(`set.${name} is not a setting the form can change`);
    else if (Object.hasOwn(out, key) && !isObject(out[key])) throw invalid(`set names ${key} both whole and by its parts`);
    else out[key] = { ...(isObject(out[key]) ? out[key] as Obj : {}), [inner]: value };
  }
  return out;
}

/** The `set` of a request. A setting that may be off is turned off with an explicit null. */
export function readConfigSet(set: unknown): Leaf[] {
  if (!isObject(set)) throw invalid("set must be an object of settings to change");
  const leaves = Object.entries(nested(set)).flatMap(([key, value]) => leavesOf(key, value));
  if (leaves.length === 0) throw invalid("set must name at least one setting");
  return leaves;
}

function valueAt(mapping: Obj, path: readonly string[]): unknown {
  return path.reduce<unknown>((at, key) => (isObject(at) && Object.hasOwn(at, key) ? at[key] : undefined), mapping);
}

/** The mapping as it must read after the edit. */
function withLeaves(mapping: Obj, leaves: readonly Leaf[]): Obj {
  const next = structuredClone(mapping);
  for (const { path: [key, inner], value } of leaves) {
    if (inner === undefined) next[key!] = value;
    else next[key!] = { ...(isObject(next[key!]) ? next[key!] as Obj : {}), [inner]: value };
  }
  return next;
}

/** The settings block with the leaves changed, or undefined when the document cannot take them. */
function editYaml(yaml: string, leaves: readonly Leaf[]): string | undefined {
  try {
    const document = YAML.parseDocument(yaml);
    if (document.errors.length > 0) return undefined;
    for (const { path, value } of leaves) document.setIn(path, value);
    return document.toString({ lineWidth: 0 });
  } catch {
    // An alias stands where a setting should go, or an anchor others point at would be lost.
    return undefined;
  }
}

const NO_BLOCK: Omit<ConfigParts, "body"> = { open: "---\n", yaml: "", close: "---\n" };

/** The file with those settings changed and everything else as it was, or undefined when that cannot be done. */
export function editConfigText(text: string, leaves: readonly Leaf[]): string | undefined {
  const before = inspectConfig(text);
  // A block that cannot be read has nothing to edit, and no second one is put above it.
  if (before.issues.some((issue) => issue.key === null)) return undefined;
  const changed = leaves.filter(({ path, value }) => !isDeepStrictEqual(valueAt(before.mapping, path), value));
  if (changed.length === 0) return text;
  const parts = splitConfig(text) ?? { ...NO_BLOCK, body: text };
  const yaml = editYaml(parts.yaml, changed);
  if (yaml === undefined) return undefined;
  const block = parts.open.endsWith("\r\n") ? yaml.replace(/\r?\n/g, "\r\n") : yaml;
  const edited = `${parts.open}${block}${parts.close}${parts.body}`;
  const after = inspectConfig(edited);
  const same = after.body === parts.body && isDeepStrictEqual(after.mapping, withLeaves(before.mapping, changed));
  return same ? edited : undefined;
}

/** Each issue with the line its setting is on, where the block can be read that far. */
export function locateIssues(text: string, issues: readonly ConfigIssue[]): ConfigIssue[] {
  const parts = splitConfig(text);
  if (!parts || issues.every((issue) => issue.line !== null)) return [...issues];
  const lineCounter = new YAML.LineCounter();
  const { contents } = YAML.parseDocument(parts.yaml, { lineCounter });
  const lines = new Map<string, number>();
  // Two deep is as far as a setting goes: `runs`, and `runs.hourly` inside it.
  const note = (node: unknown, within: string): void => {
    for (const { key, value } of YAML.isMap(node) ? node.items : []) {
      if (!YAML.isScalar(key) || !key.range) continue;
      lines.set(`${within}${String(key.value)}`, lineCounter.linePos(key.range[0]).line + lineAfter(parts.open) - 1);
      if (!within) note(value, `${String(key.value)}.`);
    }
  };
  note(contents, "");
  return issues.map((issue) => ({ ...issue, line: issue.line ?? (issue.key === null ? null : lines.get(issue.key) ?? null) }));
}
