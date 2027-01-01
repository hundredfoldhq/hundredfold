import type { Database as DatabaseType } from "better-sqlite3";
import { readJsonBody } from "../../gateway/http-helpers.js";
import { isJsonMediaType } from "../../gateway/media-type.js";
import { badRequest, json } from "../../gateway/route-helpers.js";
import { LIMIT_NAMES, limitProblem } from "../../shared/calendar-config.js";
import { INSTANCE_CONFIG_PATH } from "../../shared/calendar-settings.js";
import fs from "node:fs";
import { validateConfigShape } from "../../shared/config.js";
import { ConfigDocumentError, patchConfigFile, patchedConfigText } from "../../shared/config-document.js";
import { parseConfigYaml } from "../../shared/config-yaml.js";
import { unchangedDuplicates } from "../../shared/fallback-chain-load.js";
import { initDb } from "../../shared/db.js";
import { CONFIG_PATH } from "../../shared/paths.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { isOperatorCaller, mayChangeLimits, mayChangeSettings, type CalendarCaller } from "../caller.js";
import { commitChangeSet } from "../changes.js";
import { onlyFields, readInteger, readReason, readText, type Body } from "../input.js";
import { runAtRisk, runNotice, type Withheld } from "../privacy/calendar-replies.js";
import type { Visibility } from "../privacy/readable.js";
import { hearRunSession, runHearer, type HearRun } from "../privacy/run-words.js";
import {
  authorOf, causeOf, CalendarError, invalid, missing, ownerFor, readCalendarBody, readOptionalBody, type CalendarRequest, type CalendarRoute,
} from "../request.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownerTimeZone } from "../store.js";
import { titlesOf } from "../titles.js";
import { configVersion, ownerSettings, readConfigText, readsExactly, writeConfigText, type ConfigIssue } from "./config.js";
import { editConfigText, locateIssues, readConfigSet } from "./config-edit.js";
import { configPathOf } from "../config-path.js";
import { calendarPersonOf } from "../own-employee.js";
import { allowList, checkConfigText, DEFAULT_CONCURRENCY, dailyLimit, monthlyLimit, periodStarts, unpricedAllowed } from "./gates.js";
import { spendOfEveryone, spendOfPerson } from "./spend.js";
import type { SubmitBody } from "./service.js";
import { costSince, listRuns, readRun, startedCount, type CalendarRun, type ProposedChange } from "./store.js";
import type { Undone } from "./undo.js";

/** The config file and the runs of contracts/calendar-api.md, and the two calls a run's own tools make. */

const MAX_CONFIG_CHARS = 32 * 1024;
const SUBMIT_MAX_BYTES = 512 * 1024;
const MAX_CHANGES = 500;

/* ── The config file (FR-051) ───────────────────────────────────────────────── */

/** How far this calendar is into each of the operator's limits on its runs (FR-058). */
function capsOf(config: HundredfoldConfig, owner: string) {
  const db = initDb();
  const { day, month } = periodStarts(Date.now(), ownerTimeZone(db, owner, config));
  return {
    runsPerDay: { used: startedCount(db, owner, day), limit: dailyLimit(config) },
    // `limit: null` is no limit (call C74): a reader must not take it for 0, for a full bar or for a number.
    monthlyUsd: { used: costSince(db, owner, month), limit: monthlyLimit(config) },
  };
}

/**
 * What runs cost this month: everyone's for the operator, and for anyone else this calendar's alone. Another owner, who
 * keeps the company's limits, sees everyone's but the operator's own calendar: how much of it ran is personal to them.
 */
function spendFor(config: HundredfoldConfig, caller: CalendarCaller, owner: string) {
  const db = initDb();
  const { month } = periodStarts(Date.now(), ownerTimeZone(db, owner, config));
  if (isOperatorCaller(caller)) return spendOfEveryone(db, month);
  if (!mayChangeLimits(caller)) return [spendOfPerson(db, calendarPersonOf(db, owner), month)];
  return spendOfEveryone(db, month).filter((row) => row.owner !== OPERATOR_ASSIGNEE);
}

function readConfig(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const owner = ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return;
  const config = r.deps.getConfig();
  const text = readConfigText(owner) ?? "";
  const { problems, issues, warnings } = checkConfigText(config, text, owner);
  json(r.res, {
    owner, text, version: configVersion(text), problems, issues: locateIssues(text, issues), warnings,
    // What the calendar works with now: with problems in the file, the last good values.
    settings: ownerSettings(owner), caps: capsOf(config, owner), spend: spendFor(config, caller, owner),
    // Where the settings are kept, who may change them, and the limits that are not a calendar's own (call C75).
    file: configPathOf(owner),
    may: { changeSettings: mayChangeSettings(caller, owner), changeLimits: mayChangeLimits(caller) },
    instance: { limits: { concurrency: config.calendar?.runs?.concurrency ?? DEFAULT_CONCURRENCY, allowUnpricedModels: unpricedAllowed(config) } },
    // Why runs are held though the file is not at fault (call C37); null, and never left out, when they are not.
    runsHeld: r.deps.runs().heldProblem(owner),
    // What users may run on is the operator's to see, never a member's or a session's.
    ...(caller.kind === "person" && mayChangeLimits(caller) ? { allowed: allowList(config) } : {}),
  });
}

interface ConfigWrite { r: CalendarRequest; caller: CalendarCaller; owner: string; body: Body; text: string; version: string }

/**
 * A write of the config file, its body holding `field` and the version it was made from; undefined once refused.
 * Its owner writes it, and a session acting for its owner may change single settings (call 12: `set`, the form's own
 * write). Nothing else does: not a session that acts for nobody or only has the calendar open to it, an employee the
 * owner granted, nor a scheduler run, and not the file's text, whose rules the scheduler's sessions then read as the
 * owner's own words.
 */
async function configWrite(r: CalendarRequest, field: string): Promise<ConfigWrite | undefined> {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  if (caller.kind !== "person" && field !== "set") {
    throw new CalendarError(403, "calendar_config_forbidden", "Only the calendar's owner may write its config file; a session may change single settings");
  }
  const body = await readCalendarBody(r.req, r.res);
  const owner = body && ownerFor(r, caller, body.owner);
  if (!body || !owner) return undefined;
  if (!mayChangeSettings(caller, owner)) {
    throw new CalendarError(403, "calendar_config_forbidden", "Only the calendar's owner, or a session acting for them, may change its settings");
  }
  onlyFields(body, ["owner", field, "expectedVersion"]);
  const text = readConfigText(owner) ?? "";
  return { r, caller, owner, body, text, version: configVersion(text) };
}

function refuseStale({ body, version }: ConfigWrite): void {
  if (body.expectedVersion !== version) throw new CalendarError(409, "version_conflict", "The config file changed since it was read");
}

/** `cause` tells a change that would break the file from a file that was already broken, which is the person's to put right first. */
function answerProblems(r: CalendarRequest, text: string, issues: ConfigIssue[], cause: "change" | "file" = "change"): void {
  const problems = issues.map((issue) => issue.message);
  const error = cause === "file"
    ? "The config file already has problems, so no setting can be changed until they are fixed"
    : "That would give the config file problems, so nothing was written";
  json(r.res, { error, code: "calendar_config_invalid", cause, problems, issues: locateIssues(text, issues) }, 422);
}

/** Write the whole file, unless it has problems that would hold runs. */
function saveConfig({ r, caller, owner, version: before }: ConfigWrite, text: string): void {
  const { issues, warnings } = checkConfigText(r.deps.getConfig(), text, owner);
  if (issues.length > 0) return answerProblems(r, text, issues);
  const version = configVersion(text);
  if (version !== before) {
    writeConfigText(owner, text);
    commitChangeSet(initDb(), owner, authorOf(caller, owner), (set) => set.record("config", owner, { version: before }, { version }));
  }
  json(r.res, { version, problems: warnings });
}

async function writeConfig(r: CalendarRequest): Promise<void> {
  const write = await configWrite(r, "text");
  if (!write) return;
  const { text } = write.body;
  if (typeof text !== "string" || text.length > MAX_CONFIG_CHARS) throw invalid(`text must be a string of at most ${MAX_CONFIG_CHARS} characters`);
  refuseStale(write);
  saveConfig(write, text);
}

/** The settings form's write: the settings it names, and nothing else in the file (call C35). */
async function patchConfig(r: CalendarRequest): Promise<void> {
  const write = await configWrite(r, "set");
  if (!write) return;
  const set = readConfigSet(write.body.set);
  refuseStale(write);
  const { issues } = checkConfigText(r.deps.getConfig(), write.text, write.owner);
  if (issues.length > 0) return answerProblems(r, write.text, issues, "file");
  const edited = readsExactly(write.owner) ? editConfigText(write.text, set) : undefined;
  if (edited === undefined || edited.length > MAX_CONFIG_CHARS) {
    throw new CalendarError(422, "calendar_config_uneditable", "The form cannot change this file without touching the rest of it. Make the change in the config file itself");
  }
  saveConfig(write, edited);
}

/** The limits a request names, each with a value it may have; a refusal otherwise. */
function readLimits(body: Record<string, unknown>): Array<[string, unknown]> {
  onlyFields(body, ["set"]);
  const { set } = body;
  if (typeof set !== "object" || set === null || Array.isArray(set) || Object.keys(set).length === 0) throw invalid("set must name at least one limit");
  const entries = Object.entries(set);
  const unknown = entries.find(([name]) => !LIMIT_NAMES.includes(name));
  if (unknown) throw invalid(`set.${unknown[0]} is not a limit: ${LIMIT_NAMES.join(", ")}`);
  const problems = entries.flatMap(([name, value]) => limitProblem(name, value) ?? []);
  if (problems.length > 0) throw invalid(problems.join(". "));
  return entries;
}

/**
 * The instance's limits on runs, written into `config.yaml` where the settings screen's own write puts them. They are the
 * operator's: a person who is an instance owner, or a session acting for one (call 12), and never a member, an employee that
 * acts for nobody or a scheduler run, because a limit on spend is not for what it limits to change.
 */
async function patchLimits(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  if (!caller) return;
  if (!mayChangeLimits(caller)) {
    throw new CalendarError(403, "calendar_limits_forbidden", "Only an owner, or a session acting for one, may change the instance's limits on runs");
  }
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const named = readLimits(body);
  const entries = named.map(([name, value]) => ({ path: [...INSTANCE_CONFIG_PATH[`limits.${name}`]!], value }));
  refuseBadResult(entries);
  patchConfigFile(CONFIG_PATH, entries);
  r.deps.reloadConfig?.();
  json(r.res, { limits: Object.fromEntries(named) });
}

/**
 * The write `PUT /api/config` makes, checked the same way: what the file would become must still load, or the gateway keeps
 * the old limit while this answers that it changed. A mistake anywhere in the file is named and nothing is written.
 */
function refuseBadResult(entries: Array<{ path: string[]; value: unknown }>): void {
  let raw: string;
  try {
    raw = fs.readFileSync(CONFIG_PATH, "utf8");
  } catch {
    throw new CalendarError(500, "calendar_config_unreadable", "config.yaml could not be read, so no limit was changed");
  }
  let text: string;
  try {
    text = patchedConfigText(raw, entries).text;
  } catch (err) {
    if (!(err instanceof ConfigDocumentError)) throw err;
    throw new CalendarError(422, "calendar_config_invalid", `${err.message}. Nothing was changed`);
  }
  const existing = parseConfigYaml(raw);
  const problems = validateConfigShape(parseConfigYaml(text), { tolerateDuplicates: unchangedDuplicates(existing as Record<string, unknown>) });
  if (problems.length > 0) {
    throw new CalendarError(422, "calendar_config_invalid", `config.yaml has problems, so no limit was changed: ${problems.join("; ")}`);
  }
}

/* ── Runs (FR-057) ──────────────────────────────────────────────────────────── */

/** A block's image carries the reason written on it, which is a run's words again. */
const unworded = <T>(image: T): T => (image && typeof image === "object" && "reason" in image ? { ...image, reason: "" } : image);

/** What a block said before a run, where that was an earlier run's words, as far as `hear` gives those. */
const vouched = <T>(image: T, hear: HearRun): T => {
  const { runId } = (image ?? {}) as { runId?: string | null };
  return runId && !hear(runId) ? unworded(image) : image;
};

/** A run that was applied has the words its session submitted. Any other has only the gateway's, on why it has none. */
const hasOwnWords = ({ status }: CalendarRun): boolean => status === "applied" || status === "undone";

/**
 * A run record for a viewer (FR-073): what it did to a Todo they may not read is left out, and if its words can name
 * anything they may not read, so are they.
 */
export function runView(visibility: Visibility, run: CalendarRun, heard: Set<string>, hear: HearRun): CalendarRun & Withheld {
  if (!visibility.anyMarked) return run;
  const readable = (todoId: string) => visibility.canReadTodo(todoId);
  const changes = run.changes.filter((change) => readable(change.todoId));
  const rejected = run.rejected.filter((item) => readable(item.change.todoId));
  // Kept from the reader whatever else is: the placer names what is at risk on the whole calendar, not what a run was shown.
  const atRisk = runAtRisk(run.atRisk, readable);
  const narrowed = changes.length !== run.changes.length || rejected.length !== run.rejected.length
    || !(hasOwnWords(run) ? hear(run.id) : hearRunSession(initDb(), visibility, run.sessionId, heard));
  if (!narrowed) {
    // What a block said before this run may be an earlier run's words, which this run's record does not vouch for.
    // Someone off a board, or kept from a note, is not given it, nor is a session, whose hidden ones are every one.
    // Anyone else gets an earlier run's only as they would get them from that run.
    const unvouched = visibility.hiddenBoards().length > 0 || visibility.hiddenNotes().length > 0;
    const before = <T>(image: T): T => (unvouched ? unworded(image) : vouched(image, hear));
    return { ...run, atRisk, changes: run.changes.map((change) => ({ ...change, before: before(change.before) })) };
  }
  return {
    ...run, summary: null, reasonWithheld: true, atRisk,
    changes: changes.map((change) => ({ ...change, why: "", before: unworded(change.before), after: unworded(change.after) })),
    rejected: rejected.map((item) => ({ ...item, change: { ...item.change, why: "" } })),
  };
}

function readRuns(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const owner = ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (!owner) return;
  const raw = r.route.url.searchParams.get("limit");
  const limit = raw === null ? 20 : readInteger(Number(raw), "limit", 1, 200);
  const visibility = r.deps.visibility();
  const heard = new Set<string>();
  const hear = runHearer(initDb(), visibility, heard);
  const runs = listRuns(initDb(), owner, limit).map((run) => runView(visibility, run, heard, hear));
  json(r.res, { ...runNotice(initDb(), heard), runs });
}

/** The run a route names, if this caller may use its calendar. */
function namedRun(r: CalendarRequest, db: DatabaseType) {
  const caller = r.deps.caller();
  if (!caller) return undefined;
  const run = readRun(db, r.params.id!);
  if (!run) throw missing("run");
  return ownerFor(r, caller, run.owner) ? { run, caller } : undefined;
}

/** With each Todo's title, for a reader who has been left only those they may read. */
function titled<T extends { todoId: string }>(db: DatabaseType, items: readonly T[]) {
  const titles = titlesOf(db, items.map((item) => item.todoId));
  return items.map((item) => ({ ...item, title: titles.get(item.todoId) ?? null }));
}

/** A run for the page about it, which names what it changed. */
function runDetail(db: DatabaseType, run: CalendarRun) {
  const rejected = run.rejected.map((item) => ({ ...item, todoId: item.change.todoId }));
  return { ...run, changes: titled(db, run.changes), rejected: titled(db, rejected), atRisk: titled(db, run.atRisk) };
}

function readOneRun(r: CalendarRequest): void {
  const named = namedRun(r, initDb());
  if (!named) return;
  const heard = new Set<string>();
  const visibility = r.deps.visibility();
  const run = runView(visibility, named.run, heard, runHearer(initDb(), visibility, heard));
  json(r.res, { ...runNotice(initDb(), heard), ...runDetail(initDb(), run) });
}

async function startRun(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  const body = caller && await readOptionalBody(r.req, r.res);
  const owner = body && caller && ownerFor(r, caller, body.owner);
  if (!caller || !body || !owner) return;
  onlyFields(body, ["owner", "reason"]);
  readReason(body.reason);
  const result = await r.deps.runs().fire(owner, "manual", causeOf(caller, owner));
  if (!result) return json(r.res, { skipped: "disabled" });
  json(r.res, result, "skipped" in result ? 200 : 202);
}

/** What an undo did or would do, of the Todos the reader may read, and whether there was more than that. */
function undoReply(r: CalendarRequest, { restored, notRestored }: Undone) {
  const visibility = r.deps.visibility();
  const mine = <T extends { todoId: string }>(items: readonly T[]) =>
    titled(initDb(), items.filter((item) => visibility.canReadTodo(item.todoId)));
  const hidden = [...restored, ...notRestored].some((item) => !visibility.canReadTodo(item.todoId));
  return { restored: mine(restored), notRestored: mine(notRestored), ...(hidden ? { hidden: true } : {}) };
}

function previewUndo(r: CalendarRequest): void {
  const named = namedRun(r, initDb());
  if (named) json(r.res, undoReply(r, r.deps.runs().previewUndo(named.run)));
}

function undo(r: CalendarRequest): void {
  const named = namedRun(r, initDb());
  if (!named) return;
  json(r.res, undoReply(r, r.deps.runs().undo(named.run, authorOf(named.caller, named.run.owner, "Run undone"))));
}

/* ── A run's own tools ──────────────────────────────────────────────────────── */

/** The calling session, which must prove which one it is. */
function runSession(r: CalendarRequest): string {
  const sessionId = r.deps.provenSession();
  if (!sessionId) throw new CalendarError(403, "calendar_run_forbidden", "A run's tools answer only a session that proves which one it is");
  return sessionId;
}

function context(r: CalendarRequest): void {
  json(r.res, r.deps.runs().context(runSession(r)));
}

const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;

function readChange(value: unknown, index: number): ProposedChange {
  const at = `changes[${index}]`;
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${at} must be an object`);
  const change = value as Body;
  onlyFields(change, ["op", "todoId", "blockId", "start", "end", "estimateMin", "why"]);
  if (!["place", "move", "remove", "estimate"].includes(change.op as string)) throw invalid(`${at}.op must be place, move, remove or estimate`);
  for (const key of ["blockId", "start", "end"] as const) {
    if (change[key] !== undefined && !isText(change[key], 64)) throw invalid(`${at}.${key} must be a string`);
  }
  if (change.estimateMin !== undefined && typeof change.estimateMin !== "number") throw invalid(`${at}.estimateMin must be a number`);
  readText(change.todoId, `${at}.todoId`, 64);
  readText(change.why, `${at}.why`, 500);
  return change as unknown as ProposedChange;
}

function readSubmit(body: Body): SubmitBody {
  onlyFields(body, ["changes", "summary", "decidedAgainst"]);
  const { changes, decidedAgainst = [] } = body;
  if (!Array.isArray(changes) || changes.length > MAX_CHANGES) throw invalid(`changes must be a list of at most ${MAX_CHANGES}`);
  if (!Array.isArray(decidedAgainst) || decidedAgainst.length > 20 || !decidedAgainst.every((item) => isText(item, 500))) {
    throw invalid("decidedAgainst must be a list of at most 20 short strings");
  }
  return { changes: changes.map(readChange), summary: readText(body.summary, "summary", 4000), decidedAgainst };
}

async function submit(r: CalendarRequest): Promise<void> {
  const sessionId = runSession(r);
  if (!isJsonMediaType(r.req.headers["content-type"])) return badRequest(r.res, "request body must be JSON");
  const parsed = await readJsonBody(r.req, r.res, { maxBytes: SUBMIT_MAX_BYTES, rejectDuplicateTopLevelKeys: true });
  if (!parsed.ok) return;
  const body = parsed.body && typeof parsed.body === "object" && !Array.isArray(parsed.body) ? parsed.body as Body : {};
  json(r.res, r.deps.runs().submit(sessionId, readSubmit(body)));
}

export const RUN_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/config", run: readConfig },
  { method: "PUT", pattern: "/api/calendar/config", run: writeConfig },
  { method: "PATCH", pattern: "/api/calendar/config", run: patchConfig },
  { method: "PATCH", pattern: "/api/calendar/limits", run: patchLimits },
  { method: "GET", pattern: "/api/calendar/runs", run: readRuns },
  { method: "POST", pattern: "/api/calendar/runs", run: startRun },
  { method: "GET", pattern: "/api/calendar/runs/:id", run: readOneRun },
  { method: "GET", pattern: "/api/calendar/runs/:id/undo", run: previewUndo },
  { method: "POST", pattern: "/api/calendar/runs/:id/undo", run: undo },
  { method: "POST", pattern: "/api/calendar/run-turn/context", run: context },
  { method: "POST", pattern: "/api/calendar/run-turn/submit", run: submit },
];
