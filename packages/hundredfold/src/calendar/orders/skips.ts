import type { Database as DatabaseType } from "better-sqlite3";
import { logger } from "../../shared/logger.js";
import { TransitionError, transition } from "../../work-items/transitions.js";
import { isPlaced } from "../apply.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { SERIES_ACTOR } from "../hooks/actor.js";
import { ownerIsActive } from "../owner-active.js";
import { hasOpenBelow, liveWorkOn } from "../series-live-work.js";
import { readSeries, type Occurrence, type OccurrenceOutcome, type Series, type SweepContext } from "../series.js";
import { MINUTE_MS } from "../time.js";
import { matchedDay, repeatDays } from "./pairs.js";
import { isSeriesId, memoById, type Edge } from "./rows.js";
import { orderWorld } from "./states.js";

/**
 * Between two repeats under "Must come after", a pair's later one goes with the earlier one (FR-031, FR-032, research R6):
 * it is skipped when that one is skipped or cancelled, and brought back when it is opened again. Nothing is remembered
 * between calls: what is stored is compared with what should be, so a gateway that stopped between two moves catches up
 * on its next sweep, and a second look changes nothing.
 *
 * Each move is made in the name of whoever moved the earlier one, so that it starts nothing their own would not.
 */

const SKIPPED_REASON = "The Todo it comes after was skipped";
const BROUGHT_BACK_REASON = "The Todo it comes after was opened again";

/** How `series.ts` closes and reconciles occurrences, given to the rules here. */
export interface PairMoves {
  reconcile(db: DatabaseType, now: number, seriesId: string): void;
  /** Skip one occurrence for `skippedFor`; false when its Todo cannot be cancelled. */
  skip(db: DatabaseType, set: ChangeSet, occurrence: Occurrence, how: PairSkip): boolean;
}

export interface PairSkip {
  actor: string;
  outcome: OccurrenceOutcome;
  reason: string;
  skippedFor: string;
  detail: Record<string, string>;
}

export interface Settled {
  skipped: number;
  broughtBack: number;
}

export interface SettleScope {
  /** A repeat that was just looked at: only it and what waits for it has a skip to make. Absent, every repeat. */
  of?: string;
  /** The Todo whose change asked for this look: what was skipped since it was closed is looked at, however long ago. */
  raisedBy?: string;
}

/** Who made a Todo's latest move, as the next move and its row in the change log are to say it too. */
interface Mover {
  actor: string;
  detail: Record<string, string>;
  author: ChangeAuthor;
}

/** What an event says of who was behind it, beside its actor (`work-items/origin.ts`, the status route). */
const WHO_KEYS = ["actorSessionId", "actorEmployee", "asOperatorEmployee", "onBehalfOf"] as const;
const SESSION = "session:";
const PREFIXED = /^(user|session|employee):/;

/**
 * A change row and an event name people differently: passed on as it stands, `operator` would read as the system. One
 * done for a person with no session behind it is that person's, and an employee's name with a session is that employee's.
 */
function authorOfMove(actor: string, { actorSessionId, onBehalfOf }: Record<string, string>): ChangeAuthor {
  if (actor === SERIES_ACTOR) return { actor: SERIES_ACTOR, source: "api" };
  const sessionId = actor.startsWith(SESSION) ? actor.slice(SESSION.length) : actorSessionId;
  const as = (name: string): ChangeAuthor => ({ actor: name, source: sessionId ? "tool" : "web", ...(sessionId ? { sessionId } : {}) });
  if (!sessionId && onBehalfOf) return as(onBehalfOf);
  if (actor === "operator") return as("@operator");
  return as(sessionId && !PREFIXED.test(actor) && !actor.startsWith("@") ? `employee:${actor}` : actor);
}

const LATEST_MOVE_SQL = `SELECT actor, detail, from_status AS fromStatus, to_status AS toStatus FROM work_item_events
  WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`;

interface Move { actor: string | null; detail: string | null; fromStatus: string | null; toStatus: string }

function moverOf(db: DatabaseType, todoId: string): Mover | undefined {
  const move = db.prepare(LATEST_MOVE_SQL).get(todoId) as Move | undefined;
  if (!move?.actor) return undefined;
  let stored: Record<string, unknown> = {};
  try {
    stored = move.detail ? (JSON.parse(move.detail) as Record<string, unknown>) : {};
  } catch {
    // A detail that does not read names nobody but the actor.
  }
  const detail = Object.fromEntries(WHO_KEYS.flatMap((key) => (typeof stored[key] === "string" ? [[key, stored[key] as string]] : [])));
  return { actor: move.actor, detail, author: authorOfMove(move.actor, detail) };
}

const statusOf = (db: DatabaseType, todoId: string): string | undefined =>
  db.prepare("SELECT status FROM work_items WHERE id = ?").pluck().get(todoId) as string | undefined;

/** A repeat is moved only while its calendar is on and its owner is there, as the sweep makes and closes nothing otherwise. */
const movable = ({ db, config }: SweepContext, series: Series): boolean => isPlaced(db, series.owner, config) && ownerIsActive(db, series.owner);

/* ── Skipping ───────────────────────────────────────────────────────────────── */

const ANY_PAIR_SQL = "SELECT 1 FROM calendar_orders WHERE kind = 'must_after' AND later_id GLOB 'ser_*' AND earlier_id GLOB 'ser_*' LIMIT 1";

/** The "Must come after" orders between repeats that count, by the later repeat: those of `of` and of what waits for it. */
function pairsBelow({ db, now }: SweepContext, of: string | undefined): Map<string, Edge[]> {
  if (db.prepare(ANY_PAIR_SQL).get() === undefined) return new Map();
  const world = orderWorld(db, now);
  const pairs = world.edges.filter((edge) => edge.kind === "must_after" && isSeriesId(edge.later) && isSeriesId(edge.earlier) && world.stateOf(edge) === "counts");
  const reached = new Set(of === undefined ? pairs.map((edge) => edge.earlier) : [of]);
  for (let size = -1; size !== reached.size;) {
    size = reached.size;
    for (const edge of pairs) if (reached.has(edge.earlier)) reached.add(edge.later);
  }
  const found = new Map<string, Edge[]>();
  for (const edge of pairs.filter((pair) => reached.has(pair.later))) found.set(edge.later, [...(found.get(edge.later) ?? []), edge]);
  return found;
}

/** An open day that nobody opened again after it was closed: one a person brought back is theirs (research R6). */
const OPEN_DAYS_SQL = `SELECT o.series_id AS seriesId, o.period_start AS periodStart, o.todo_id AS todoId, o.due_at AS dueAt,
  o.kind AS kind, o.outcome AS outcome, o.closed_at AS closedAt, o.reopened_at AS reopenedAt
  FROM calendar_occurrences o JOIN work_items w ON w.id = o.todo_id
 WHERE o.series_id = ? AND o.closed_at IS NULL AND o.reopened_at IS NULL AND w.status NOT IN ('done', 'cancelled')
 ORDER BY o.period_start`;

/**
 * The cancelled Todo this day of a later repeat is to be skipped for, if there is one: that of an earlier repeat's day
 * matched with it, over the orders `edges`. What a repeat's days are is read once for all the days asked about.
 */
function skippedBy(ctx: SweepContext): (later: string, edges: readonly Edge[] | undefined, date: string) => string | undefined {
  const days = memoById((seriesId) => repeatDays(ctx, readSeries(ctx.db, seriesId)!));
  return (later, edges, date) => {
    for (const edge of edges ?? []) {
      const earlier = days(edge.earlier);
      const matched = matchedDay(days(later), earlier, date);
      const todoId = matched === undefined ? undefined : earlier.todoOn(matched);
      if (todoId !== undefined && statusOf(ctx.db, todoId) === "cancelled") return todoId;
    }
    return undefined;
  };
}

function skipOne(ctx: SweepContext, moves: PairMoves, series: Series, occurrence: Occurrence, earlier: string): boolean {
  const mover = moverOf(ctx.db, earlier);
  if (!mover) return false;
  const byHand = mover.actor !== SERIES_ACTOR && occurrence.kind === "must_do";
  const how: PairSkip = { actor: mover.actor, detail: mover.detail, outcome: byHand ? "skipped_by_person" : "skipped", reason: SKIPPED_REASON, skippedFor: earlier };
  return commitChangeSet(ctx.db, series.owner, mover.author, (set) => moves.skip(ctx.db, set, occurrence, how));
}

/** Skip every later day whose earlier one is cancelled. One being worked on, in review or with open sub-Todos stays. */
function skipLater(ctx: SweepContext, moves: PairMoves, scope: SettleScope): number {
  const { db } = ctx;
  const skipsFor = skippedBy(ctx);
  let skipped = 0;
  for (const [later, edges] of pairsBelow(ctx, scope.of)) {
    const series = readSeries(db, later)!;
    // A paused repeat's open days stay as they are (specs/013-todo-calendar, FR-048).
    if (series.paused || !movable(ctx, series)) continue;
    moves.reconcile(db, ctx.now, later);
    for (const occurrence of db.prepare(OPEN_DAYS_SQL).all(later) as Occurrence[]) {
      const earlier = skipsFor(later, edges, occurrence.periodStart);
      if (earlier === undefined || liveWorkOn(db, occurrence.todoId) !== undefined || hasOpenBelow(db, occurrence.todoId)) continue;
      if (skipOne(ctx, moves, series, occurrence, earlier)) skipped++;
    }
  }
  return skipped;
}

/* ── What a day was skipped for ─────────────────────────────────────────────── */

/** The row of a Todo's latest move. */
const latestMoveRow = (todo: string): string => `(SELECT m.rowid FROM work_item_events m
    WHERE m.work_item_id = ${todo} AND m.to_status IS NOT NULL ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)`;

export interface Skip {
  todoId: string;
  /** The earlier Todo it was skipped for. */
  earlier: string;
  /** The repeat that one is a day of. */
  earlierRepeat: string | null;
}

const SKIPS_SQL = `
  SELECT s.todoId AS todoId, s.earlier AS earlier, o.series_id AS earlierRepeat
  FROM (SELECT w.id AS todoId, CASE WHEN json_valid(e.detail) THEN json_extract(e.detail, '$.skippedFor') END AS earlier
          FROM work_items w JOIN work_item_events e ON e.rowid = ${latestMoveRow("w.id")}
         WHERE w.id IN (SELECT value FROM json_each(?)) AND w.status = 'cancelled') s
  LEFT JOIN calendar_occurrences o ON o.todo_id = s.earlier
  WHERE s.earlier IS NOT NULL`;

/** Which of these Todos are cancelled by a pair's skip, as their latest move, read for all of them at once. */
export const skipsOf = (db: DatabaseType, todoIds: readonly string[]): Skip[] =>
  db.prepare(SKIPS_SQL).all(JSON.stringify(todoIds)) as Skip[];

/* ── Bringing back ──────────────────────────────────────────────────────────── */

/** How far back closed days are looked at, as the calendar lists them (`RECENT_CLOSED_DAYS`). */
const LOOK_BACK_MS = 14 * 24 * 60 * MINUTE_MS;

/** A closed day whose latest move is a skip for a Todo that is there and no longer cancelled. */
const RETURNABLE_SQL = `
  SELECT o.series_id AS seriesId, o.period_start AS periodStart, o.todo_id AS todoId, o.due_at AS dueAt, o.kind AS kind,
    e.from_status AS "from", x.id AS earlier
  FROM calendar_occurrences o
  JOIN work_items w ON w.id = o.todo_id AND w.status = 'cancelled'
  JOIN work_item_events e ON e.rowid = ${latestMoveRow("o.todo_id")}
  JOIN work_items x ON x.id = CASE WHEN json_valid(e.detail) THEN json_extract(e.detail, '$.skippedFor') END AND x.status <> 'cancelled'
  WHERE o.closed_at >= ?
  ORDER BY o.period_start, o.series_id`;

interface Returnable extends Pick<Occurrence, "seriesId" | "periodStart" | "todoId" | "dueAt" | "kind"> {
  from: "backlog" | "blocked";
  earlier: string;
}

function lookSince({ db, now }: SweepContext, { raisedBy }: SettleScope): string {
  const recent = new Date(now - LOOK_BACK_MS).toISOString();
  if (raisedBy === undefined) return recent;
  const closed = db.prepare("SELECT MAX(created_at) FROM work_item_events WHERE work_item_id = ? AND to_status = 'cancelled'")
    .pluck().get(raisedBy) as string | null;
  return closed !== null && closed < recent ? closed : recent;
}

function returnOne(ctx: SweepContext, series: Series, day: Returnable): boolean {
  const { db } = ctx;
  const mover = moverOf(db, day.earlier);
  if (!mover) return false;
  return commitChangeSet(db, series.owner, mover.author, (set) => {
    try {
      transition(day.todoId, day.from, mover.actor, { undoSkip: day.earlier, detail: { reason: BROUGHT_BACK_REASON, ...mover.detail } });
    } catch (error) {
      if (!(error instanceof TransitionError)) throw error;
      logger.warn(`[calendar] could not bring back the skipped occurrence ${day.todoId}: ${error.message}`);
      return false;
    }
    set.record("series", series.id, { board: series.board, skipped: day.todoId }, { board: series.board, todoId: day.todoId }, BROUGHT_BACK_REASON);
    return true;
  });
}

/**
 * Bring back what was skipped only because of a Todo that is open again, or done, whatever has become of the order since:
 * not a day another earlier one of it would skip again. A skippable day whose period is over stays skipped too, as the
 * calendar would only skip it again.
 */
function bringBack(ctx: SweepContext, scope: SettleScope): number {
  const days = ctx.db.prepare(RETURNABLE_SQL).all(lookSince(ctx, scope)) as Returnable[];
  if (days.length === 0) return 0;
  const pairs = pairsBelow(ctx, undefined);
  const skipsAgain = skippedBy(ctx);
  let returned = 0;
  for (const day of days) {
    if (day.kind === "skippable" && Date.parse(day.dueAt) <= ctx.now) continue;
    const series = readSeries(ctx.db, day.seriesId);
    if (!series || !movable(ctx, series) || skipsAgain(series.id, pairs.get(series.id), day.periodStart) !== undefined) continue;
    if (returnOne(ctx, series, day)) returned++;
  }
  return returned;
}

/**
 * Skip and bring back until every pair is as it should be: a chain is followed in the same call. A day is skipped for a
 * cancelled Todo and brought back for one that is not, so no move here is ever taken back by the next.
 */
export function settlePairs(ctx: SweepContext, moves: PairMoves, scope: SettleScope = {}): Settled {
  const settled: Settled = { skipped: 0, broughtBack: 0 };
  for (;;) {
    const broughtBack = bringBack(ctx, scope);
    const skipped = skipLater(ctx, moves, scope);
    settled.broughtBack += broughtBack;
    settled.skipped += skipped;
    if (broughtBack + skipped === 0) return settled;
  }
}
