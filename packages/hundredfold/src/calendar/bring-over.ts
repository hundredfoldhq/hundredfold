import fs from "node:fs";
import path from "node:path";
import type { Database as DatabaseType } from "better-sqlite3";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { commitChangeSet, type ChangeAuthor } from "./changes.js";
import { accountInUse, readConnection } from "./google/connections.js";
import { copyTokens, readTokens, removeTokens, type GoogleTokens } from "./google/token-files.js";
import { fileIsSeeded, hashOfCalendarFile } from "./operator-account.js";
import { CalendarError } from "./request.js";
import { configFile, moveLastGood, ownerSettings, readConfigText, writeConfigText } from "./runs/config.js";
import { applyPlan, planRefusal } from "./bring-over-apply.js";
import { fingerprintOf, isEmpty, isGivenReason, nothingToDo, planBringOver, wordsIn } from "./bring-over-plan.js";
import type { BringOverContext, Left, Plan, Preview } from "./bring-over-types.js";

export { TABLE_RULES } from "./bring-over-types.js";
export type { BringOverContext, Preview } from "./bring-over-types.js";

/**
 * Bring over (spec 013, call C80): the button that moves what was typed on the operator's account's other calendar to
 * `@operator`'s, after showing exactly what it will do.
 *
 * One function works out a plan (`bring-over-plan.ts`) and another applies it (`bring-over-apply.ts`). The preview is
 * made from the plan, and so is the move, which works the plan out again inside its transaction: if that is not the plan
 * the person saw, by its fingerprint, nothing moves and the new preview is the answer.
 *
 * A token file is copied to its new name before the rows change, and the old one removed after, so a crash leaves a spare
 * file and never a lost connection. The calendar file is carried after the rows, and a crash before it leaves the plan
 * still asking for it, so pressing again finishes it.
 */

/** A refusal with its status, and the preview it makes true, for the answers that say what the move would now be. */
export class BringOverRefusal extends CalendarError {
  constructor(status: number, code: string, message: string, readonly preview?: Preview) {
    super(status, code, message);
    this.name = "BringOverRefusal";
  }
}

const refuse = (status: number, code: string, message: string, preview?: Preview): BringOverRefusal =>
  new BringOverRefusal(status, code, message, preview);

/* ── The preview ────────────────────────────────────────────────────────────── */

const countRows = (db: DatabaseType, sql: string, ...args: unknown[]): number => db.prepare(sql).pluck().get(...args) as number;

function movesOf(db: DatabaseType, plan: Plan): Record<string, number> {
  const kinds = plan.busy.length === 0 ? 0 : countRows(db, "SELECT COUNT(*) FROM calendar_busy_kinds WHERE busy_id IN (SELECT value FROM json_each(?))", JSON.stringify(plan.busy.map((step) => step.id)));
  const { connection } = plan;
  const connected = connection.kind === "move";
  const { made, held } = wordsIn(plan);
  return {
    calendar_busy_blocks: plan.busy.length, calendar_busy_kinds: kinds, calendar_day_overrides: plan.overrides.moved.length,
    calendar_schedules: plan.schedules.moved.length, calendar_work_blocks: plan.blocks.length, calendar_series: plan.series.length,
    calendar_connections: connected ? 1 : 0, calendar_external_events: connected ? connection.events : 0,
    calendar_google_events: connected ? connection.synced : 0, calendar_private_words: made + held,
  };
}

function leftOf(plan: Plan): Left[] {
  const left: Left[] = plan.overrides.left.map((date) => ({ what: `The changed day ${date}`, why: "The Operator's calendar has one that day, which stays" }));
  if (plan.file.kind === "left") left.push({ what: "The calendar file", why: "The Operator's calendar file was changed, so it stays; the other is shown below, to copy from" });
  if (plan.connection.kind === "drop") {
    left.push({ what: `The Google account ${plan.connection.account}`, why: "The Operator's calendar has one connected, which stays; this one is disconnected" });
  }
  if (plan.schedules.merged.length > 0) {
    left.push({ what: "Working hours nobody changed", why: "They do not move: whatever used them uses the Operator's of the same name, whether or not those were changed, or its default" });
  }
  left.push({ what: "Past scheduler runs", why: "They are never moved: they stay readable through your own name" });
  left.push({ what: "The record of earlier changes", why: "It is not moved, and undoing one of them is refused afterwards" });
  return left;
}

/** The reasons on blocks that move that are somebody's words: a block says one sentence of the calendar's own, so they are not kept. */
function replacedReasons(db: DatabaseType, plan: Plan): number {
  const reasons = db.prepare("SELECT reason FROM calendar_work_blocks WHERE id IN (SELECT value FROM json_each(?))").pluck().all(JSON.stringify(plan.blocks)) as string[];
  return reasons.filter((reason) => isGivenReason(reason)).length;
}

function keepsClockTime(db: DatabaseType, plan: Plan): Preview["keepsClockTime"] {
  if (plan.zones.from === plan.zones.to) return { workHours: [], changedDays: 0, repeats: 0 };
  const repeating = countRows(db, "SELECT COUNT(*) FROM calendar_busy_blocks WHERE owner = ? AND repeat IS NOT NULL", plan.from);
  return {
    workHours: plan.schedules.moved.filter((move) => !move.zoned).map((move) => move.as),
    changedDays: plan.overrides.moved.length, repeats: plan.series.length + repeating,
  };
}

function namedOf(plan: Plan, home: string): Preview["named"] {
  const text = plan.file.kind === "none" ? undefined : readConfigText(plan.from, home);
  return {
    schedules: plan.schedules.moved.map((move) => move.as),
    ...(text === undefined ? {} : { file: { text, replaces: plan.file.kind === "replace" } }),
  };
}

export function previewOf({ db, home }: BringOverContext, plan: Plan): Preview {
  return {
    fingerprint: fingerprintOf(plan), from: plan.from, moves: movesOf(db, plan),
    deleted: { calendar_deadline_states: plan.deadlineStates, calendar_causes: plan.causes.dropped },
    left: leftOf(plan), named: namedOf(plan, home), privateWords: wordsIn(plan).made + wordsIn(plan).held,
    zones: { ...plan.zones, differ: plan.zones.from !== plan.zones.to }, closesOnly: isEmpty(plan),
    replacedReasons: replacedReasons(db, plan), takesZone: plan.target.turnOn && plan.target.zone !== null,
    keepsClockTime: keepsClockTime(db, plan), turnsOnOperator: plan.target.turnOn,
  };
}

/** What would be done now, as the person is told it. A refusal that holds whatever the plan is says so. */
export function previewBringOver(ctx: BringOverContext, from: string): Preview {
  const plan = planBringOver(ctx, from);
  const preview = previewOf(ctx, plan);
  const refusal = planRefusal(plan);
  if (refusal) throw refuse(409, refusal.code, refusal.message, preview);
  if (nothingToDo(plan)) throw refuse(409, "nothing_to_bring", "There is nothing on that calendar to bring over, and it is closed", preview);
  return preview;
}

/* ── The move ───────────────────────────────────────────────────────────────── */

export interface Seams {
  /** Test seam: runs between the token file being copied and the rows changing. */
  afterTokenCopied?(): void;
  /** Test seam: runs between the rows changing and the old token file going. */
  afterRows?(): void;
}

export type Outcome =
  | { kind: "moved"; preview: Preview; finish(): Promise<string[]> }
  | { kind: "stale"; preview: Preview };

/** The plan was not the one the person saw: nothing moved, and the transaction says what it is now. */
class Changed extends Error {
  constructor(readonly plan: Plan) {
    super("the plan changed");
  }
}

/** The plan, worked out again inside the transaction, and the preview of it, made before a row has moved. */
function applyOnce(ctx: BringOverContext, from: string, seen: string, author: ChangeAuthor): { plan: Plan; preview: Preview } {
  return ctx.db.transaction(() => {
    const plan = planBringOver(ctx, from);
    if (fingerprintOf(plan) !== seen) throw new Changed(plan);
    const preview = previewOf(ctx, plan);
    commitChangeSet(ctx.db, OPERATOR_ASSIGNEE, author, (set) => applyPlan(ctx.db, plan, set, ctx.config));
    return { plan, preview };
  }).immediate();
}

/** The old calendar file goes aside, whole, so that the calendar reads as unedited and its text is not lost. */
function setAside(from: string, home: string): void {
  const file = configFile(from, home);
  const folder = path.join(path.dirname(file), "brought-over");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const free = fs.existsSync(path.join(folder, path.basename(file))) ? `${Date.now()}-${path.basename(file)}` : path.basename(file);
  fs.renameSync(file, path.join(folder, free));
}

/** The other's calendar file takes the place of `@operator`'s, which is still as shipped, with what was last good in it. */
function carryFile(plan: Plan, home: string): void {
  if (plan.file.kind !== "replace" && plan.file.kind !== "aside") return;
  const text = readConfigText(plan.from, home);
  if (text === undefined || hashOfCalendarFile(text) !== plan.file.hash) return;
  // Already carried, and only the old file left to put aside: pressing again finishes what an error stopped.
  if (plan.file.kind === "replace") {
    if (!fileIsSeeded(OPERATOR_ASSIGNEE, home)) return;
    writeConfigText(OPERATOR_ASSIGNEE, text, home);
    moveLastGood(plan.from, OPERATOR_ASSIGNEE, home);
  }
  setAside(plan.from, home);
  // Read once, so that what was last good is what the file says now.
  ownerSettings(OPERATOR_ASSIGNEE, home);
}

/** What is left to do once the rows have moved: the old token file goes, and a grant nobody holds any more is withdrawn. */
function finishing(ctx: BringOverContext, plan: Plan, held: GoogleTokens | undefined, revoke: BringOverHooks["revoke"]): () => Promise<string[]> {
  removeTokens(ctx.home, plan.from);
  const { connection } = plan;
  const last = connection.kind === "drop" && held !== undefined && !accountInUse(ctx.db, connection.account);
  return async () => {
    const unfinished: string[] = [];
    // An error with the file is told, not thrown: both calendars are placed again either way, and pressing again carries on.
    try { carryFile(plan, ctx.home); } catch { unfinished.push("calendar file"); }
    if (last && revoke) await revoke(plan.from, held).catch(() => undefined);
    return unfinished;
  };
}

export interface BringOverHooks extends Seams {
  /** Withdraws a Google grant, as disconnecting does; best effort. */
  revoke?(owner: string, held: GoogleTokens | undefined): Promise<void>;
}

/** The new preview is the answer when the plan is no longer the one that was seen. */
function stale(ctx: BringOverContext, changed: Changed): Outcome {
  return { kind: "stale", preview: previewOf(ctx, changed.plan) };
}

/** What can be said before anything is touched: what can never be done now, nothing to do, or a plan that is not the one seen. */
function beforeTouching(ctx: BringOverContext, plan: Plan, seen: string): Outcome | undefined {
  const refusal = planRefusal(plan);
  if (refusal) throw refuse(409, refusal.code, refusal.message, previewOf(ctx, plan));
  if (nothingToDo(plan)) throw refuse(409, "nothing_to_bring", "There is nothing on that calendar to bring over, and it is closed", previewOf(ctx, plan));
  return fingerprintOf(plan) === seen ? undefined : { kind: "stale", preview: previewOf(ctx, plan) };
}

/** The rows move in one transaction; if they do not, the copy of the token file is the one thing there is to take back. */
function moveRows(ctx: BringOverContext, from: string, seen: string, author: ChangeAuthor, copied: boolean): { plan: Plan; preview: Preview } | Outcome {
  try {
    return applyOnce(ctx, from, seen, author);
  } catch (error) {
    if (copied && !readConnection(ctx.db, OPERATOR_ASSIGNEE)) removeTokens(ctx.home, OPERATOR_ASSIGNEE);
    if (error instanceof Changed) return stale(ctx, error);
    throw error;
  }
}

/**
 * Do what the person saw, the preview of `seen`. Answers `stale`, moving nothing, when what would be done is not that now.
 * Throws a `BringOverRefusal` for what can never be done now.
 */
export function bringOver(ctx: BringOverContext, from: string, seen: string, author: ChangeAuthor, hooks: BringOverHooks = {}): Outcome {
  const first = planBringOver(ctx, from);
  const early = beforeTouching(ctx, first, seen);
  if (early) return early;
  const held = first.connection.kind === "none" ? undefined : readTokens(ctx.home, from);
  const copied = first.connection.kind === "move" && copyTokens(ctx.home, from, OPERATOR_ASSIGNEE);
  hooks.afterTokenCopied?.();
  const done = moveRows(ctx, from, seen, author, copied);
  if ("kind" in done) return done;
  hooks.afterRows?.();
  return { kind: "moved", preview: done.preview, finish: finishing(ctx, done.plan, held, hooks.revoke) };
}
