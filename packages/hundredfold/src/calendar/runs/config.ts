import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { HUNDREDFOLD_HOME, TEMPLATE_DIR } from "../../shared/paths.js";
import { configPathOf } from "../config-path.js";
import type { PlacerBuffers, PlacerSettings } from "../placer/types.js";

/**
 * The per-user scheduler config file, `calendar/<owner-file>.md` (contracts/config-file.md, FR-051): YAML
 * frontmatter for settings and Markdown rules the run's session reads. It is seeded from `template/calendar.md`
 * when its user turns their calendar on, never written over by an upgrade, and re-read every time.
 *
 * A problem in it holds that user's runs. The placer goes on working: each placement value that cannot be read
 * keeps the last good one.
 */

export interface RunSettings {
  employee: string | null;
  engine: string | null;
  model: string | null;
  effort: string | null;
  defaultEstimateMin: number;
  defaultMinChunkMin: number;
  bufferBeforeMeetingMin: number;
  bufferAfterMeetingMin: number;
  bufferBetweenBlocksMin: number;
  breakAfterMin: number | null;
  breakMin: number | null;
  freezeWindowMin: number;
  horizonDays: number;
  warnMarginDays: { soft: number; hard: number };
  stackLimit: number;
  autoScheduleNewPersonalTodos: boolean;
  /** `enabled`: whether AI runs happen at all (call C75). `hourly`: whether the hourly one includes this calendar. */
  runs: { enabled: boolean; hourly: boolean };
  dayLoadWarnPercent: number;
  notify: { blockStart: boolean; leadMin: number; dailyPlan: boolean };
}

/** What a user with no file, and a key the file leaves out, gets. */
export const DEFAULT_RUN_SETTINGS: RunSettings = {
  employee: null, engine: null, model: null, effort: null,
  defaultEstimateMin: 30, defaultMinChunkMin: 30,
  bufferBeforeMeetingMin: 0, bufferAfterMeetingMin: 10, bufferBetweenBlocksMin: 0, breakAfterMin: null, breakMin: null,
  freezeWindowMin: 60, horizonDays: 14, warnMarginDays: { soft: 1, hard: 2 }, stackLimit: 5,
  autoScheduleNewPersonalTodos: false, runs: { enabled: true, hourly: true }, dayLoadWarnPercent: 85,
  notify: { blockStart: false, leadMin: 5, dailyPlan: false },
};

type Obj = Record<string, unknown>;
/** `parts` are the settings inside one that holds others. */
type Rule = readonly [ok: (value: unknown) => boolean, wanted: string, parts?: Readonly<Record<string, Rule>>];

const isObject = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const whole = (min: number, max: number): Rule =>
  [(value) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max, `a whole number from ${min} to ${max}`];
const orNull = ([ok, wanted]: Rule): Rule => [(value) => value === null || ok(value), `${wanted}, or null`];
const bool: Rule = [(value) => typeof value === "boolean", "true or false"];
const name: Rule = orNull([(value) => typeof value === "string" && value.trim() !== "" && value.length <= 200, "a name"]);
/** A setting that holds exactly these others, each passing its rule. */
const shape = (keys: Record<string, Rule>): Rule => [
  (value) => isObject(value) && Object.keys(value).every((key) => Object.hasOwn(keys, key) && keys[key]![0](value[key])),
  `a list of its own settings, indented under it: ${Object.keys(keys).join(", ")}`,
  keys,
];

const RULES: Readonly<Record<keyof RunSettings, Rule>> = {
  employee: name,
  engine: name,
  model: name,
  effort: name,
  defaultEstimateMin: whole(1, 1440),
  defaultMinChunkMin: whole(5, 480),
  bufferBeforeMeetingMin: whole(0, 240),
  bufferAfterMeetingMin: whole(0, 240),
  bufferBetweenBlocksMin: whole(0, 240),
  breakAfterMin: orNull(whole(15, 1440)),
  breakMin: orNull(whole(5, 240)),
  freezeWindowMin: whole(0, 1440),
  horizonDays: whole(1, 60),
  warnMarginDays: shape({ soft: whole(0, 30), hard: whole(0, 30) }),
  stackLimit: whole(1, 100),
  autoScheduleNewPersonalTodos: bool,
  runs: shape({ enabled: bool, hourly: bool }),
  dayLoadWarnPercent: whole(1, 100),
  notify: shape({ blockStart: bool, leadMin: whole(0, 240), dailyPlan: bool }),
};

export interface ParsedConfig {
  /** The keys the file sets to a usable value, and no others. */
  set: Partial<RunSettings>;
  /** The Markdown rules, comments taken out. */
  rules: string;
  /** What is wrong with the file. Any of these holds its user's runs. */
  problems: string[];
}

/**
 * The settings block at the top: after blank lines or a byte order mark, if an editor left any (`\s` takes both).
 * Only a fence that starts a line closes it, so a setting or a comment may hold dashes of its own.
 */
const FRONTMATTER = /^(\s*---[ \t]*\r?\n)((?:[\s\S]*?\r?\n)??)(---[ \t]*(?:\r?\n|$))/;
const COMMENT = /<!--[\s\S]*?-->/g;

/** Something wrong with the file: what, and where when that is known. */
export interface ConfigIssue {
  message: string;
  /** The setting it is about, `runs.hourly` for one inside another; null when it is about the block as a whole. */
  key: string | null;
  /** The line of the file, from 1. */
  line: number | null;
}

/** The file taken apart: joined in this order, its parts are the file again. */
export interface ConfigParts { open: string; yaml: string; close: string; body: string }

/** Undefined when the file has no settings block. */
export function splitConfig(text: string): ConfigParts | undefined {
  const match = FRONTMATTER.exec(text);
  return match ? { open: match[1]!, yaml: match[2]!, close: match[3]!, body: text.slice(match[0].length) } : undefined;
}

/** The line of the file, from 1, that the text after `before` starts on. */
export const lineAfter = (before: string): number => before.split("\n").length;

export interface InspectedConfig {
  /** Every setting in the file as it stands, good or not; empty when the block cannot be read. */
  mapping: Obj;
  /** The keys set to a usable value, and no others. */
  set: Partial<RunSettings>;
  /** The text below the settings block, untouched. */
  body: string;
  issues: ConfigIssue[];
}

const unreadable = (message: string, line: number): InspectedConfig => ({ mapping: {}, set: {}, body: "", issues: [{ message, key: null, line }] });

/** The first line of a YAML error, and its line in the file, where the settings start on `first`. */
function yamlError(error: unknown, first: number): InspectedConfig {
  const mark = (error as { mark?: { line?: number } }).mark;
  const message = (error instanceof Error ? error.message : String(error)).split("\n")[0];
  return unreadable(`the settings are not valid YAML: ${message}`, (mark?.line ?? 0) + first);
}

/** What is wrong with one setting: of one that holds others, each of those that is wrong, by its own name. */
function issuesOf(rules: Readonly<Record<string, Rule>>, key: string, value: unknown, within = ""): ConfigIssue[] {
  const name = `${within}${key}`;
  if (!Object.hasOwn(rules, key)) return [{ message: `unknown setting: ${name}`, key: name, line: null }];
  const [ok, wanted, parts] = rules[key]!;
  if (ok(value)) return [];
  if (parts && isObject(value)) return Object.entries(value).flatMap(([inner, innerValue]) => issuesOf(parts, inner, innerValue, `${name}.`));
  return [{ message: `${name} must be ${wanted}`, key: name, line: null }];
}

function inspectMapping(mapping: Obj, body: string): InspectedConfig {
  const set: Obj = {};
  const issues: ConfigIssue[] = [];
  for (const [key, value] of Object.entries(mapping)) {
    const wrong = issuesOf(RULES, key, value);
    if (wrong.length === 0) set[key] = value;
    issues.push(...wrong);
  }
  return { mapping, set: set as Partial<RunSettings>, body, issues };
}

/** Read the file. An issue about one setting has no line yet: `locateIssues` finds it (config-edit.ts). */
export function inspectConfig(text: string): InspectedConfig {
  const parts = splitConfig(text);
  if (!parts) {
    const rest = text.trimStart();
    const opened = lineAfter(text.slice(0, text.length - rest.length));
    return rest.startsWith("---") ? unreadable("the settings block between the --- lines is not closed", opened) : inspectMapping({}, text);
  }
  const first = lineAfter(parts.open);
  let parsed: unknown;
  try {
    parsed = yaml.load(parts.yaml, { schema: yaml.JSON_SCHEMA }) ?? {};
  } catch (error) {
    return yamlError(error, first);
  }
  return isObject(parsed) ? inspectMapping(parsed, parts.body) : unreadable("the settings must be lines of a name, a colon and a value", first);
}

export const rulesOf = (body: string): string => body.replace(COMMENT, "").trim();

export function parseRunConfig(text: string): ParsedConfig {
  const { set, body, issues } = inspectConfig(text);
  return { set, rules: rulesOf(body), problems: issues.map((issue) => issue.message) };
}

/** A whole set of settings: what is given over the defaults, with the nested mappings filled key by key. */
export function fillSettings(set: Partial<RunSettings>): RunSettings {
  return {
    ...DEFAULT_RUN_SETTINGS,
    ...set,
    warnMarginDays: { ...DEFAULT_RUN_SETTINGS.warnMarginDays, ...set.warnMarginDays },
    runs: { ...DEFAULT_RUN_SETTINGS.runs, ...set.runs },
    notify: { ...DEFAULT_RUN_SETTINGS.notify, ...set.notify },
  };
}

export const configFile = (owner: string, home: string = HUNDREDFOLD_HOME): string => path.join(home, configPathOf(owner));

/** Undefined when the owner has no file. A file that cannot be read for another reason throws. */
export function readConfigText(owner: string, home?: string): string | undefined {
  try {
    return fs.readFileSync(configFile(owner, home), "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether the file is the text it reads as. One in another encoding has had bytes replaced, which a write would keep. */
export function readsExactly(owner: string, home?: string): boolean {
  try {
    return isUtf8(fs.readFileSync(configFile(owner, home)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/** What `expectedVersion` names: a hash of the file's bytes, a missing file being an empty one. */
export const configVersion = (text: string): string => createHash("sha256").update(text, "utf-8").digest("hex").slice(0, 32);

function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: "utf-8", mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (error) {
    // Nothing of a write that did not finish is left beside the file.
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function writeConfigText(owner: string, text: string, home?: string): void {
  writeAtomic(configFile(owner, home), text);
}

/** Give the owner the template's file, unless they have one: it is never written over. */
export function seedConfigFile(owner: string, home?: string): boolean {
  const file = configFile(owner, home);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, fs.readFileSync(path.join(TEMPLATE_DIR, "calendar.md"), "utf-8"), { encoding: "utf-8", flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/* ── The last good values ───────────────────────────────────────────────────── */

const lastGoodFile = (owner: string, home: string): string =>
  path.join(home, "state", "calendar", `settings-${path.basename(configPathOf(owner), ".md")}.json`);

const remembered = new Map<string, Partial<RunSettings>>();

function readLastGood(file: string): Partial<RunSettings> {
  const known = remembered.get(file);
  if (known) return known;
  let stored: unknown;
  try {
    stored = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch {
    stored = {};
  }
  const good = Object.fromEntries(Object.entries(isObject(stored) ? stored : {})
    .filter(([key, value]) => Object.hasOwn(RULES, key) && RULES[key as keyof RunSettings][0](value))) as Partial<RunSettings>;
  remembered.set(file, good);
  return good;
}

function remember(file: string, good: Partial<RunSettings>): void {
  if (JSON.stringify(good) === JSON.stringify(readLastGood(file))) return;
  remembered.set(file, good);
  try {
    writeAtomic(file, `${JSON.stringify(good)}\n`);
  } catch {
    // Only a restart would miss them, and it then has the defaults.
  }
}

/** A file, and what a write of it that never finished left beside it. None of them being there is no error. */
function removeWritten(file: string): void {
  const folder = path.dirname(file);
  const unfinished = fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.startsWith(`${path.basename(file)}.tmp-`)) : [];
  for (const each of [file, ...unfinished.map((name) => path.join(folder, name))]) fs.rmSync(each, { force: true });
}

/** The owner's account is gone, and with it their config file and the last good values read from it. */
export function forgetConfig(owner: string, home: string = HUNDREDFOLD_HOME): void {
  const lastGood = lastGoodFile(owner, home);
  removeWritten(configFile(owner, home));
  remembered.delete(lastGood);
  removeWritten(lastGood);
}

/**
 * One calendar's file and what was last good in it become another's (Bring over, call C80): the file at `to` is written by
 * the caller, and this carries the last good values, so a file with a problem is read over the same ones it was before.
 * The first calendar is left with neither.
 */
export function moveLastGood(from: string, to: string, home: string = HUNDREDFOLD_HOME): void {
  const source = lastGoodFile(from, home);
  const good = readLastGood(source);
  const target = lastGoodFile(to, home);
  remembered.delete(target);
  removeWritten(target);
  remember(target, good);
  remembered.delete(source);
  removeWritten(source);
}

/** A file with no problems is the whole truth; one with problems is read over what was good before. */
function usableSet(owner: string, home: string): Partial<RunSettings> {
  const text = readConfigText(owner, home);
  if (text === undefined) return {};
  const parsed = parseRunConfig(text);
  const file = lastGoodFile(owner, home);
  const good = parsed.problems.length === 0 ? parsed.set : { ...readLastGood(file), ...parsed.set };
  remember(file, good);
  return good;
}

/** The owner's settings as the placer works with them, whatever state their file is in. */
export function ownerSettings(owner: string, home: string = HUNDREDFOLD_HOME): RunSettings {
  let set: Partial<RunSettings> = {};
  try {
    set = usableSet(owner, home);
  } catch {
    set = readLastGood(lastGoodFile(owner, home));
  }
  return fillSettings(set);
}

export function placerSettings(settings: RunSettings): PlacerSettings {
  const { defaultEstimateMin, defaultMinChunkMin, freezeWindowMin, horizonDays, warnMarginDays, dayLoadWarnPercent } = settings;
  return { defaultEstimateMin, defaultMinChunkMin, freezeWindowMin, horizonDays, warnMarginDays, dayLoadWarnPercent };
}

export function placerBuffers(settings: RunSettings): PlacerBuffers {
  return {
    beforeMeetingMin: settings.bufferBeforeMeetingMin,
    afterMeetingMin: settings.bufferAfterMeetingMin,
    betweenBlocksMin: settings.bufferBetweenBlocksMin,
    breakAfterMin: settings.breakAfterMin,
    breakMin: settings.breakMin,
  };
}
