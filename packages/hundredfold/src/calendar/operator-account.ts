import { createHash } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { notifyDispatchScheduleChanged } from "../work-items/dispatch-schedule-changes.js";
import { accessWrite, getGrant, writeGrant } from "../accounts/board-members.js";
import { revokeOpenResets } from "../accounts/tokens.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { OPERATOR_SLOT_SQL, operatorDecisionPending } from "./operator-mode.js";
import { readConfigText } from "./runs/config.js";
import { instanceTimeZone, listSchedules, readCalendarOwner, SEEDED_SCHEDULES, updateOwnerSettings, type CalendarConfigSource, type CalendarSchedule } from "./store.js";

/**
 * Which account is the operator (spec 013, call C60). `@operator` is one person, but an instance may have several owner
 * accounts, who are different people, and a signed-in owner holds both `@operator` and `user:<id>`. The operator's
 * own account is named here, once, so that its own-name calendar can fold into `@operator`'s: the Todos on it move
 * across (todo-schedule.ts), and the calendar itself is turned off when nothing typed is on it. Nothing is deleted
 * and no row changes owner, so unsetting puts everything back.
 *
 * The setting is a row of its own table because `migrate.ts` refuses an upgraded home whose existing tables changed
 * shape. The row is never deleted: no row is "never chosen", a row with no `user_id` is a decision to have none (which
 * the one-owner rule below must not undo), and a row whose account has since stopped being an active owner is a
 * choice that lapsed. {@link readOperatorChoice} tells the three apart, and {@link standsForOperator} is the one
 * question the calendar asks of it.
 */

export const CALENDAR_OPERATOR_ACCOUNT_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_operator_account (
  id              INTEGER PRIMARY KEY,
  user_id         TEXT,
  chosen_by       TEXT NOT NULL,
  chosen_at       TEXT NOT NULL,
  own_off_user_id TEXT,
  confirmed_at    TEXT,
  CHECK (id = 1)
)`;

/**
 * What was done to the setting, and by whom, so that nobody changes who the operator is unseen: every choice, confirmation,
 * hand-over, unset and recovery. Words only about accounts, never about what is personal.
 */
export const CALENDAR_OPERATOR_EVENTS_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS calendar_operator_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,
  by         TEXT NOT NULL,
  account_id TEXT,
  detail     TEXT
)`;

/** Appended to the end of `V2_ADDITIVE_TABLES` and to the exact-shape list in `migrate.ts`. */
export const CALENDAR_OPERATOR_TABLES: ReadonlyArray<{ name: string; tableDdl: string; ddl: string }> = [
  { name: "calendar_operator_account", tableDdl: CALENDAR_OPERATOR_ACCOUNT_TABLE_DDL, ddl: `${CALENDAR_OPERATOR_ACCOUNT_TABLE_DDL};` },
  { name: "calendar_operator_events", tableDdl: CALENDAR_OPERATOR_EVENTS_TABLE_DDL, ddl: `${CALENDAR_OPERATOR_EVENTS_TABLE_DDL};` },
];

export { OPERATOR_SLOT_SQL } from "./operator-mode.js";

interface Row { userId: string | null; chosenBy: string; chosenAt: string; ownOffUserId: string | null; confirmedAt: string | null }

function readRow(db: DatabaseType): Row | undefined {
  return db.prepare(
    `SELECT user_id AS userId, chosen_by AS chosenBy, chosen_at AS chosenAt, own_off_user_id AS ownOffUserId, confirmed_at AS confirmedAt
       FROM calendar_operator_account WHERE id = 1`,
  ).get() as Row | undefined;
}

const activeOwners = (db: DatabaseType): Array<{ id: string; displayName: string }> =>
  db.prepare("SELECT id, display_name AS displayName FROM users WHERE status = 'active' AND instance_role = 'owner' ORDER BY created_at, id").all() as
    Array<{ id: string; displayName: string }>;

/** The accounts that may be chosen. */
export const operatorAccountChoices = activeOwners;

export type OperatorChoice =
  /** Nobody has chosen, and the one-owner rule has not applied. */
  | { state: "never" }
  /** Someone chose none, on purpose. */
  | { state: "unset"; chosenBy: string; chosenAt: string; confirmedAt: null }
  /** An account was chosen that is no longer an active owner, so the choice asks to be made again. */
  | { state: "lapsed"; accountId: string; chosenBy: string; chosenAt: string; confirmedAt: string | null }
  | { state: "chosen"; accountId: string; chosenBy: string; chosenAt: string; confirmedAt: string | null };

export function readOperatorChoice(db: DatabaseType): OperatorChoice {
  const row = readRow(db);
  if (!row) return { state: "never" };
  const { chosenBy, chosenAt } = row;
  if (row.userId === null) return { state: "unset", chosenBy, chosenAt, confirmedAt: null };
  const slot = db.prepare(`SELECT ${OPERATOR_SLOT_SQL}`).pluck().get() as string | null;
  return { state: slot ? "chosen" : "lapsed", accountId: row.userId, chosenBy, chosenAt, confirmedAt: row.confirmedAt };
}

/** The chosen account's id; undefined for all of the others, which the calendar reads alike. */
export function operatorAccountOf(db: DatabaseType): string | undefined {
  const choice = readOperatorChoice(db);
  return choice.state === "chosen" ? choice.accountId : undefined;
}

/** Whether this person slot is the operator, so that its calendar and its Todos are `@operator`'s. */
export function standsForOperator(db: DatabaseType, slot: string): boolean {
  const account = operatorAccountOf(db);
  return account !== undefined && slot === `user:${account}`;
}

/* ── What the gateway is told when something here changes ────────────────────── */

type Listener = () => void;
const changeListeners = new Set<Listener>();
const appliedListeners = new Set<(owners: readonly string[]) => void>();

/** Runs once the choice (or an account it depends on) changed, after the change has committed. */
export function onOperatorAccountChange(listener: Listener): () => void {
  changeListeners.add(listener);
  return () => void changeListeners.delete(listener);
}

/** Runs once `reconcile` has made the calendars match, with the calendars whose readers should read again. */
export function onOperatorAccountApplied(listener: (owners: readonly string[]) => void): () => void {
  appliedListeners.add(listener);
  return () => void appliedListeners.delete(listener);
}

function fireChange(): void {
  // After the write that raised it commits: an account is created or changed inside its caller's transaction.
  setImmediate(() => {
    for (const listener of changeListeners) listener();
  }).unref?.();
}

/* ── Choosing ────────────────────────────────────────────────────────────────── */

export type OperatorEventKind = "chosen" | "confirmed" | "handed_over" | "unset" | "recovered";

export interface OperatorEvent { id: number; at: string; kind: OperatorEventKind; by: string; accountId: string | null; detail: string | null }

function recordEvent(db: DatabaseType, event: Omit<OperatorEvent, "id" | "detail"> & { detail?: string }): void {
  db.prepare("INSERT INTO calendar_operator_events (at, kind, by, account_id, detail) VALUES (?, ?, ?, ?, ?)")
    .run(event.at, event.kind, event.by, event.accountId, event.detail ?? null);
}

/** The latest changes to the setting, newest first. */
export function operatorEvents(db: DatabaseType, limit = 20): OperatorEvent[] {
  return db.prepare("SELECT id, at, kind, by, account_id AS accountId, detail FROM calendar_operator_events ORDER BY id DESC LIMIT ?").all(limit) as OperatorEvent[];
}

/**
 * Writes the row. A write that changes the account (an unset included) clears `confirmed_at`; `confirmedAt` sets it,
 * and rewrites who chose and when, so the row says who confirmed. Choosing the same account again, a demotion and
 * `reconcile` leave a confirmation alone.
 */
function write(db: DatabaseType, userId: string | null, chosenBy: string, at: string, confirmedAt: string | null = null): void {
  db.prepare(
    `INSERT INTO calendar_operator_account (id, user_id, chosen_by, chosen_at, own_off_user_id, confirmed_at) VALUES (1, ?, ?, ?, NULL, ?)
     ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, chosen_by = excluded.chosen_by, chosen_at = excluded.chosen_at,
       confirmed_at = CASE
         WHEN excluded.confirmed_at IS NOT NULL THEN excluded.confirmed_at
         WHEN calendar_operator_account.user_id IS excluded.user_id THEN calendar_operator_account.confirmed_at
         ELSE NULL END`,
  ).run(userId, chosenBy, at, confirmedAt);
}

export class NotAnOwnerError extends Error {
  constructor() {
    super("Only an active owner account can be the operator's");
    this.name = "NotAnOwnerError";
  }
}

export interface ChoiceOptions {
  /** Confirm it too: this is when other owner accounts lose sight of what is personal to the operator. */
  confirm?: boolean;
  /** The kind this is recorded as, when it is a hand-over or a recovery rather than a plain choice. */
  kind?: OperatorEventKind;
  detail?: string;
  /** The caller records the event itself. */
  silent?: boolean;
}

/**
 * Every private board an owner made private is theirs from the moment others stop being on it: the owner role, in the
 * same step as the confirmation, since the operator is no longer on a board another owner created (call C78). The
 * grant itself is told to nobody: the choice it is part of is watched whole, and tells them if what they hold changed.
 */
function giveOwnersTheirBoards(db: DatabaseType, operatorAccount: string, at: string): void {
  const rows = db.prepare(
    `SELECT p.department AS department, substr(p.changed_by, 6) AS userId FROM board_privacy p
       JOIN users u ON u.id = substr(p.changed_by, 6)
      WHERE p.private = 1 AND p.personal_owner IS NULL AND p.changed_by LIKE 'user:%'
        AND u.status = 'active' AND u.instance_role = 'owner' AND u.id <> ?`,
  ).all(operatorAccount) as Array<{ department: string; userId: string }>;
  for (const row of rows) {
    if (getGrant(db, row.userId, row.department)?.role === "owner") continue;
    writeGrant(db, { userId: row.userId, department: row.department, role: "owner", grantedBy: "gateway", now: Date.parse(at) });
  }
}

/**
 * Choose the account (an id), or none (null). `by` is who chose, for the record. The caller then runs `reconcile`.
 * With `confirm` it closes what is personal to the operator to every other owner account, in one transaction: the
 * boards they made private become theirs, and the reset links of the chosen account end, since another owner may be
 * holding one. It changes which private boards every owner reads, so it is a write the access watchers see.
 */
export function setOperatorAccount(db: DatabaseType, userId: string | null, by: string, at = new Date().toISOString(), options: ChoiceOptions = {}): void {
  if (userId !== null && !activeOwners(db).some((owner) => owner.id === userId)) throw new NotAnOwnerError();
  if (userId === null && options.confirm) throw new Error("A choice of nobody has nothing to confirm");
  accessWrite(db, () => db.transaction(() => {
    // Choosing the account a confirmation already holds, without confirming again, changes nothing: not who chose, not when.
    if (options.confirm !== true && isConfirmedFor(readRow(db), userId)) return;
    write(db, userId, by, at, options.confirm ? at : null);
    if (userId !== null && options.confirm) closeForOthers(db, userId, at);
    if (!options.silent) recordEvent(db, { kind: options.kind ?? plainKind(userId, options.confirm === true), by, accountId: userId, at, detail: options.detail });
  }).immediate());
}

const isConfirmedFor = (row: Row | undefined, userId: string | null): boolean => row !== undefined && row.userId === userId && row.confirmedAt !== null;

const plainKind = (userId: string | null, confirm: boolean): OperatorEventKind => (userId === null ? "unset" : confirm ? "confirmed" : "chosen");

/** What confirming closes to the other owner accounts, in the step that records it: their boards become theirs, and a link another owner may hold ends. */
function closeForOthers(db: DatabaseType, accountId: string, at: string): void {
  giveOwnersTheirBoards(db, accountId, at);
  revokeOpenResets(db, accountId, Date.parse(at));
}

const calendarIsOn = (db: DatabaseType, owner: string): boolean => readCalendarOwner(db, owner)?.enabled === true;

/** An own-name calendar that is planning while `@operator`'s is not: folding it would leave that person with none. */
export function leavesNobodyPlanned(db: DatabaseType, accountId: string): boolean {
  return calendarIsOn(db, `user:${accountId}`) && !calendarIsOn(db, OPERATOR_ASSIGNEE);
}

/**
 * With exactly one owner account it is the operator's, chosen by itself once and then stored: a second owner never
 * unsets it, and unsetting it by hand is not undone. With none or several it waits to be chosen. True when it chose.
 */
export function chooseOnlyOwner(db: DatabaseType, at = new Date().toISOString()): boolean {
  if (readRow(db)) return false;
  const owners = activeOwners(db);
  if (owners.length !== 1) return false;
  // Choosing turns the own-name calendar off, and nothing turns `@operator`'s on by itself, so nobody would be planned.
  if (leavesNobodyPlanned(db, owners[0]!.id)) return false;
  write(db, owners[0]!.id, "auto", at);
  recordEvent(db, { kind: "chosen", by: "auto", accountId: owners[0]!.id, at });
  return true;
}

/** An account was created or changed (role, status): a lone owner is chosen, and the calendars follow whatever that did. */
export function noteAccountsChanged(db: DatabaseType): void {
  // A database that has not been migrated (an account made while the tables are still being built) has nothing to follow.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'calendar_operator_account'").get()) return;
  chooseOnlyOwner(db);
  fireChange();
}

/* ── What is typed on the own-name calendar ──────────────────────────────────── */

/**
 * The blocks that are somebody's doing and not the placer's: set by hand, pinned (other than a Todo's fixed time, which
 * follows the Todo), or with work marked done. The rest were released when the choice applied.
 */
export const TYPED_BLOCKS_SQL = "owner = ? AND (source = 'person' OR (pinned = 1 AND source <> 'fixed') OR done_min > 0)";

const count = (db: DatabaseType, sql: string, owner: string): number => (db.prepare(sql).pluck().get(owner) as number) > 0 ? 1 : 0;

/** Whether one schedule is still exactly as turning the calendar on made it: a seeded name, hours and no zone of its own. */
export const scheduleIsSeeded = (schedule: CalendarSchedule): boolean => schedule.timeZone === null
  && SEEDED_SCHEDULES.some((seed) => seed.name === schedule.name && JSON.stringify(schedule.weekly) === JSON.stringify(seed.weekly));

function schedulesAreSeeded(db: DatabaseType, owner: string): boolean {
  const own = listSchedules(db, owner);
  if (own.length === 0) return true;
  const row = readCalendarOwner(db, owner);
  const sameSet = own.length === SEEDED_SCHEDULES.length && SEEDED_SCHEDULES.every((seed) => own.some((schedule) => schedule.name === seed.name))
    && own.every(scheduleIsSeeded);
  return sameSet && row?.defaultScheduleId === own[0]!.id;
}

/**
 * The sha-256 of every `template/calendar.md` this product has shipped, which is what a calendar file is given when
 * the calendar is turned on. A file that still hashes to one of them was never edited. When the template changes, the
 * hash of the old one stays here and the new one is added (a test fails until it is), so a file nobody touched is not
 * taken for one somebody changed.
 */
export const SHIPPED_CALENDAR_FILES: readonly string[] = [
  "7c9d6230dd922e2c15a677d0db5e6ef6d7cc5248adb7c65cff95c4eda39aaa12",
  // Adds `runs.enabled` (the switch for AI runs).
  "6baed134b76b3acfc3bc54a0d760400f85e02bbeade7db44779306344ce01bb5",
  // Says "unavailable time" and "days off" where it said "busy time" and "time off".
  "b79e0cb664a797582513f90f2683777e900c24592abff9d3613e41662ffd87b6",
];

export const hashOfCalendarFile = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Whether the calendar file is still the one it was given: a missing file is, and so is one nobody edited. */
export function fileIsSeeded(owner: string, home?: string): boolean {
  const text = readConfigText(owner, home);
  return text === undefined || SHIPPED_CALENDAR_FILES.includes(hashOfCalendarFile(text));
}

/** The zone turning the calendar on gave it is the instance's; any other was chosen. */
function zoneIsSeeded(db: DatabaseType, owner: string, config: CalendarConfigSource): boolean {
  const zone = readCalendarOwner(db, owner)?.timeZone ?? null;
  return zone === null || zone === instanceTimeZone(config);
}

/** What a person types in rows, each with the count of it on a calendar: a label for the setting to say, and the question. */
const TYPED_ROWS: ReadonlyArray<readonly [label: string, sql: string]> = [
  ["busy time", "SELECT COUNT(*) FROM calendar_busy_blocks WHERE owner = ? AND all_day = 0"],
  ["days off", "SELECT COUNT(*) FROM calendar_busy_blocks WHERE owner = ? AND all_day = 1"],
  ["changed days", "SELECT COUNT(*) FROM calendar_day_overrides WHERE owner = ?"],
  ["repeating Todos", "SELECT COUNT(*) FROM calendar_series WHERE owner = ?"],
  ["hand-placed blocks", `SELECT COUNT(*) FROM calendar_work_blocks WHERE ${TYPED_BLOCKS_SQL} AND done_min = 0`],
  ["work marked done", "SELECT COUNT(*) FROM calendar_work_blocks WHERE owner = ? AND done_min > 0"],
  ["a Google connection", "SELECT COUNT(*) FROM calendar_connections WHERE owner = ?"],
];

/**
 * What a person typed on this calendar, which nothing moves to `@operator`'s until it is agreed how (call C60), so a
 * calendar that holds any of it stays on. Empty when there is none. A schedule, a file or a zone that is still what
 * turning the calendar on gave it is not typed. Read after the placer has had its say, so a block it placed is gone.
 */
export function typedOnCalendar(db: DatabaseType, owner: string, config: CalendarConfigSource, home?: string): string[] {
  const held = TYPED_ROWS.filter(([, sql]) => count(db, sql, owner)).map(([label]) => label);
  if (!schedulesAreSeeded(db, owner)) held.push("schedules you changed");
  if (!zoneIsSeeded(db, owner, config)) held.push("a time zone you set");
  if (!fileIsSeeded(owner, home)) held.push("a calendar file you changed");
  return held;
}

export type OperatorAccountState = "unset" | "merged" | "kept";

export interface OperatorAccountView {
  /** The chosen account, which reads as none once it is no longer an active owner. */
  accountId: string | null;
  /** A choice was made and its account has since stopped being an active owner, so it asks again. */
  lapsed: boolean;
  /** `merged`: its own-name calendar is folded into `@operator`'s. `kept`: it stays, for what is typed on it. */
  state: OperatorAccountState;
  /** What keeps an own-name calendar on, while `kept`. */
  keptFor: string[];
  /**
   * The chosen account's own-name calendar (or that of one whose choice lapsed) is off and the choice did not turn it
   * off, so ending the choice does not bring it back and its Todos are planned nowhere until its owner turns it on.
   */
  ownCalendarStaysOff: boolean;
  /** The chosen account's own-name calendar is on. Absent while no account is chosen. */
  ownCalendarOn?: boolean;
  /** Who may be chosen, and for whom choosing turns `@operator`'s calendar on: theirs is on while it is off. */
  choices: Array<{ id: string; displayName: string; turnsOnOperator: boolean }>;
  /** What the setting says: never chosen, unset on purpose, chosen, or a choice that lapsed. Every owner reads it (call C79). */
  choice: OperatorChoice["state"];
  /** Who chose and when; null while never chosen. `gateway-token` and `auto` are not accounts. */
  chosenBy: string | null;
  chosenAt: string | null;
  /** Confirmed: other owner accounts have lost sight of what is personal to the operator. Until then nothing is closed. */
  confirmed: boolean;
  confirmedAt: string | null;
  /** What was done to the setting lately, newest first, `recover` included, so nobody changes it unseen. */
  events: OperatorEvent[];
  /** Another owner account cannot be made until this one is decided. */
  secondOwnerBlocked: boolean;
}

function choicesOf(db: DatabaseType): OperatorAccountView["choices"] {
  return activeOwners(db).map((owner) => ({ ...owner, turnsOnOperator: leavesNobodyPlanned(db, owner.id) }));
}

/** The account whose own-name calendar the choice concerns: the chosen one, or the one whose choice lapsed. */
function accountConcerned(db: DatabaseType): string | undefined {
  const choice = readOperatorChoice(db);
  if (choice.state === "chosen") return choice.accountId;
  if (choice.state !== "lapsed") return undefined;
  return db.prepare("SELECT 1 FROM users WHERE id = ?").get(choice.accountId) ? choice.accountId : undefined;
}

function ownCalendarStaysOff(db: DatabaseType): boolean {
  const account = accountConcerned(db);
  return account !== undefined && !calendarIsOn(db, `user:${account}`) && readRow(db)?.ownOffUserId !== account;
}

function confirmationOf(db: DatabaseType): Pick<OperatorAccountView, "choice" | "chosenBy" | "chosenAt" | "confirmed" | "confirmedAt" | "events" | "secondOwnerBlocked"> {
  const row = readRow(db);
  // A choice of nobody has nothing confirmed, whatever its row remembers.
  const confirmedAt = row !== undefined && row.userId !== null ? row.confirmedAt : null;
  return {
    choice: readOperatorChoice(db).state,
    chosenBy: row ? row.chosenBy : null,
    chosenAt: row ? row.chosenAt : null,
    confirmed: confirmedAt !== null,
    confirmedAt,
    events: operatorEvents(db, 10),
    secondOwnerBlocked: operatorDecisionPending(db),
  };
}

export function viewOperatorAccount(db: DatabaseType, config: CalendarConfigSource, home?: string): OperatorAccountView {
  return { ...viewCalendarFold(db, config, home), ...confirmationOf(db) };
}

function viewCalendarFold(db: DatabaseType, config: CalendarConfigSource, home?: string): Omit<OperatorAccountView, keyof ReturnType<typeof confirmationOf>> {
  const accountId = operatorAccountOf(db) ?? null;
  const choices = choicesOf(db);
  const lapsed = readOperatorChoice(db).state === "lapsed";
  const staysOff = ownCalendarStaysOff(db);
  if (accountId === null) return { accountId, lapsed, state: "unset", keptFor: [], ownCalendarStaysOff: staysOff, choices };
  const own = `user:${accountId}`;
  // Typed rows keep the calendar, on or off: one turned off by hand is still the way back to what was typed. On with
  // nothing typed is a calendar that has yet to be turned off, so it reads as folded: it holds nothing to keep.
  const keptFor = typedOnCalendar(db, own, config, home);
  const ownCalendarOn = calendarIsOn(db, own);
  return keptFor.length > 0
    ? { accountId, lapsed, state: "kept", keptFor, ownCalendarOn, ownCalendarStaysOff: staysOff, choices }
    : { accountId, lapsed, state: "merged", keptFor: [], ownCalendarOn, ownCalendarStaysOff: staysOff, choices };
}

/**
 * Whether turning this calendar on directly has to be refused: it is the chosen account's own-name calendar, its Todos
 * are the Operator's now, and nothing typed is on it to go back to. One with something typed may be turned back on.
 */
export function refusesTurningOn(db: DatabaseType, owner: string, config: CalendarConfigSource, home?: string): boolean {
  const chosen = operatorAccountOf(db);
  if (chosen === undefined || owner !== `user:${chosen}` || calendarIsOn(db, owner)) return false;
  return typedOnCalendar(db, owner, config, home).length === 0;
}

/* ── Making the calendars match ──────────────────────────────────────────────── */

export interface Reconciler {
  /** Place this calendar now, which releases the blocks of Todos that have left it. */
  repair(owner: string): void;
  /** Place this calendar soon. */
  request(owner: string): void;
}

/**
 * Makes the calendars match the choice, and may be run again at any time. For a chosen account whose own-name calendar
 * is on, it is placed once (its unpinned blocks go, for its Todos now belong to `@operator`'s), and turned off if nothing typed
 * is then on it. A calendar this turned off comes back on when its account is no longer the chosen one, whether
 * unset, replaced or demoted. Both calendars are then placed, and the readers told.
 */
export function reconcile(db: DatabaseType, calendars: Reconciler, config: CalendarConfigSource, home?: string): void {
  const chosen = operatorAccountOf(db);
  const owners = new Set<string>([OPERATOR_ASSIGNEE]);
  const earlier = readRow(db)?.ownOffUserId ?? undefined;
  if (earlier !== undefined && earlier !== chosen) {
    // An account that was deleted since has no calendar to turn back on.
    if (db.prepare("SELECT 1 FROM users WHERE id = ?").get(earlier)) {
      updateOwnerSettings(db, `user:${earlier}`, { enabled: true }, config);
      owners.add(`user:${earlier}`);
    }
    db.prepare("UPDATE calendar_operator_account SET own_off_user_id = NULL WHERE id = 1").run();
  }
  if (chosen !== undefined) {
    owners.add(`user:${chosen}`);
    foldOwnCalendar(db, chosen, calendars, config, home);
  }
  for (const owner of owners) calendars.request(owner);
  // A Todo's start date begins in the zone of the calendar it is on, so what is armed to start work may now start elsewhen.
  notifyDispatchScheduleChanged();
  for (const listener of appliedListeners) listener([...owners]);
}

/** Places the chosen account's own-name calendar once, and turns it off if nothing typed is left on it. */
function foldOwnCalendar(db: DatabaseType, chosen: string, calendars: Reconciler, config: CalendarConfigSource, home?: string): void {
  const own = `user:${chosen}`;
  if (!calendarIsOn(db, own)) return;
  // What is typed is read before the repair as well as after it: nothing the repair does may be what decides.
  const typedBefore = typedOnCalendar(db, own, config, home).length > 0;
  calendars.repair(own);
  if (typedBefore) return;
  // Where `@operator`'s calendar is off, the own-name one is the one that plans, so it stays.
  if (!calendarIsOn(db, OPERATOR_ASSIGNEE)) return;
  if (typedOnCalendar(db, own, config, home).length > 0) return;
  updateOwnerSettings(db, own, { enabled: false }, config);
  db.prepare("UPDATE calendar_operator_account SET own_off_user_id = ? WHERE id = 1").run(chosen);
}
