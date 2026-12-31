import type { Database as DatabaseType } from "better-sqlite3";
import { logger } from "../../shared/logger.js";
import { actorSession } from "../../work-items/origin.js";
import { TransitionError, transition } from "../../work-items/transitions.js";
import { isPlaced } from "../apply.js";
import { commitChangeSet, type ChangeAuthor, type ChangeSet } from "../changes.js";
import { SERIES_ACTOR } from "../hooks/actor.js";
import { ownerIsActive } from "../owner-active.js";
import { boardMemberIdOf } from "../privacy/readable.js";
import { hasOpenBelow, liveWorkOn } from "../series-live-work.js";
import { readSeries, type Occurrence, type OccurrenceOutcome, type Series, type SweepContext } from "../series.js";
import { MINUTE_MS } from "../time.js";
import { matchedDay, repeatDays, waitingDay, type RepeatDays } from "./pairs.js";
import { dateMustAfter, isSeriesId, memoById, takesLaterDay, type Edge } from "./rows.js";
import { orderWorld } from "./states.js";

/**
 * Between two repeats under "Must come after", a pair's later one goes with the earlier one (FR-031, FR-032, research R6):
 * it is skipped when that one is skipped or cancelled, and brought back when it is opened again. Nothing is remembered
 * between calls: what is stored is compared with what should be, so a gateway that stopped between two moves catches up
 * on its next sweep, and a second look changes nothing.
 *
 * Each move is made in the name of whoever decided it: who cancelled the earlier one, opened it again, or changed the order
 * or repeat that still held the day. So it starts nothing that their own move would not.
 */

const SKIPPED_REASON = "The Todo it comes after was skipped";
const BROUGHT_BACK_REASON = "The Todo it comes after was opened again";
const RELEASED_REASON = "No Todo it must come after is skipped any more";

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
  /** The Todo whose change asked for this look: the days matched with it are looked at, however long ago they were skipped. */
  raisedBy?: string;
  /** Who changed an order or a repeat, where that asked for this look: a day it releases returns in their name. */
  changedBy?: ChangeAuthor;
}

/** The row of a Todo's latest move. */
const latestMoveRow = (todo: string): string => `(SELECT m.rowid FROM work_item_events m
    WHERE m.work_item_id = ${todo} AND m.to_status IS NOT NULL ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)`;

/** Who made a move, as the next move and its row in the change log are to say it too. */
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

const LATEST_MOVE_SQL = `SELECT actor, detail FROM work_item_events
  WHERE work_item_id = ? AND to_status IS NOT NULL ORDER BY created_at DESC, rowid DESC LIMIT 1`;

/** The latest move that opened a cancelled Todo again, of any of these. */
const LATEST_REOPENING_SQL = `SELECT actor, detail FROM work_item_events
  WHERE work_item_id IN (SELECT value FROM json_each(?)) AND from_status = 'cancelled' AND to_status <> 'cancelled'
  ORDER BY created_at DESC, rowid DESC LIMIT 1`;

interface Move { actor: string | null; detail: string | null }

function moverFrom(move: Move | undefined): Mover | undefined {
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

const moverOf = (db: DatabaseType, todoId: string): Mover | undefined => moverFrom(db.prepare(LATEST_MOVE_SQL).get(todoId) as Move | undefined);

/** Whoever last opened one of these again, or else moved the first. */
const openerOf = (db: DatabaseType, earlier: readonly string[]): Mover | undefined =>
  moverFrom(db.prepare(LATEST_REOPENING_SQL).get(JSON.stringify(earlier)) as Move | undefined) ?? moverOf(db, earlier[0]!);

const moverBy = (author: ChangeAuthor): Mover => ({ actor: author.actor, detail: { ...actorSession(author.sessionId) }, author });

/** What asked for the look that found a day free to return. */
interface Asked {
  /** The Todos opened again, or brought back, since it began. */
  raised: ReadonlySet<string>;
  changedBy: ChangeAuthor | undefined;
}

interface Releaser {
  mover: Mover;
  reason: string;
}

const JUST_OPENED_SQL = `SELECT 1 FROM work_item_events e WHERE e.rowid = ${latestMoveRow("?")} AND e.from_status = 'cancelled'`;

/**
 * Who released a day whose earlier Todos are these. A reopening did only where it is what asked for this look: a day that was
 * still held after it was released by something else, such as an order removed. A later sweep cannot tell which it was, so on
 * a board member's calendar it makes the move theirs, as the calendar acts for them there (`causeOfSeries`).
 */
function releaserOf(db: DatabaseType, series: Series, earlier: readonly string[], { raised, changedBy }: Asked): Releaser | undefined {
  const opened = earlier.filter((todoId) => raised.has(todoId) && db.prepare(JUST_OPENED_SQL).get(todoId) !== undefined);
  if (opened.length === 0 && changedBy) return { mover: moverBy(changedBy), reason: RELEASED_REASON };
  const theirs = opened.length === 0 && boardMemberIdOf(db, series.owner) !== undefined;
  const mover = theirs ? moverBy({ actor: series.owner, source: "api" }) : openerOf(db, opened.length > 0 ? opened : earlier);
  return mover && { mover, reason: BROUGHT_BACK_REASON };
}

const closeOf = (db: DatabaseType, todoId: string): { status: string; closedAt: string | null } | undefined =>
  db.prepare("SELECT status, closed_at AS closedAt FROM work_items WHERE id = ?").get(todoId) as { status: string; closedAt: string | null } | undefined;

/** A repeat is moved only while its calendar is on and its owner is there, as the sweep makes and closes nothing otherwise. */
const movable = ({ db, config }: SweepContext, series: Series): boolean => isPlaced(db, series.owner, config) && ownerIsActive(db, series.owner);

/* ── Skipping ───────────────────────────────────────────────────────────────── */

const ANY_PAIR_SQL = "SELECT 1 FROM calendar_orders WHERE kind = 'must_after' AND later_id GLOB 'ser_*' AND earlier_id GLOB 'ser_*' LIMIT 1";

const isPair = (edge: Edge): boolean => edge.kind === "must_after" && isSeriesId(edge.later) && isSeriesId(edge.earlier);

/**
 * Between repeats an order can stop counting and start again with nobody touching it: one of the two starts an agent for a
 * while, or a loop comes and goes. It then takes only what is skipped from here on, as one just set does (FR-031).
 */
function datePairs({ db, now }: SweepContext): void {
  if (db.prepare(ANY_PAIR_SQL).get() === undefined) return;
  const world = orderWorld(db, now);
  for (const edge of world.edges.filter(isPair)) {
    const counts = world.stateOf(edge) === "counts";
    if (counts !== (edge.mustSince !== null)) dateMustAfter(db, edge.id, counts ? new Date(now).toISOString() : null);
  }
}

/** The "Must come after" orders between repeats that count, by the later repeat: those of `of` and of what waits for it. */
function pairsBelow({ db, now }: SweepContext, of: string | undefined): Map<string, Edge[]> {
  if (db.prepare(ANY_PAIR_SQL).get() === undefined) return new Map();
  const world = orderWorld(db, now);
  const pairs = world.edges.filter((edge) => isPair(edge) && world.stateOf(edge) === "counts");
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

/** The days of each repeat, read once for all the days asked about. */
type DaysOf = (seriesId: string) => RepeatDays;

const daysReader = (ctx: SweepContext): DaysOf => memoById((seriesId) => repeatDays(ctx, readSeries(ctx.db, seriesId)!));

/** The Todo of an earlier repeat's day matched with a later one's, and the order that matches them. */
interface Matched { edge: Edge; todoId: string }

/** Those of this day of a later repeat, over the orders `edges`. */
function matchedTodos(days: DaysOf, later: string, edges: readonly Edge[] | undefined, date: string): Matched[] {
  return (edges ?? []).flatMap((edge) => {
    const earlier = days(edge.earlier);
    const matched = matchedDay(days(later), earlier, date);
    const todoId = matched === undefined ? undefined : earlier.todoOn(matched);
    return todoId === undefined ? [] : [{ edge, todoId }];
  });
}

/** Whether `later` was being worked on, or in review, when `earlier` was cancelled or has been since. */
const WORKED_ON_SQL = `
  SELECT 1 FROM work_item_events c JOIN work_item_events w
    ON w.work_item_id = @later AND w.to_status IN ('executing', 'in_review') AND w.rowid >= COALESCE(
      (SELECT MAX(p.rowid) FROM work_item_events p WHERE p.work_item_id = @later AND p.to_status IS NOT NULL AND p.rowid < c.rowid), 0)
  WHERE c.rowid = ${latestMoveRow("@earlier")} LIMIT 1`;

/**
 * The cancelled Todo a later repeat's day is to be skipped for, if there is one among those matched with it: one cancelled
 * before the order counted takes nothing. Work that was under way when it was cancelled stays open, though it has paused since.
 */
function skippedBy(db: DatabaseType, matched: readonly Matched[], later: string): string | undefined {
  return matched.find(({ edge, todoId }) => {
    const earlier = closeOf(db, todoId);
    return earlier?.status === "cancelled" && takesLaterDay(edge, earlier.closedAt) && db.prepare(WORKED_ON_SQL).get({ later, earlier: todoId }) === undefined;
  })?.todoId;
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
  const days = daysReader(ctx);
  let skipped = 0;
  for (const [later, edges] of pairsBelow(ctx, scope.of)) {
    const series = readSeries(db, later)!;
    // A paused repeat's open days stay as they are (specs/013-todo-calendar, FR-048), and so do those a deleted one left.
    if (series.paused || series.endedAt !== null || !movable(ctx, series)) continue;
    moves.reconcile(db, ctx.now, later);
    for (const occurrence of db.prepare(OPEN_DAYS_SQL).all(later) as Occurrence[]) {
      const earlier = skippedBy(db, matchedTodos(days, later, edges, occurrence.periodStart), occurrence.todoId);
      if (earlier === undefined || liveWorkOn(db, occurrence.todoId) !== undefined || hasOpenBelow(db, occurrence.todoId)) continue;
      if (skipOne(ctx, moves, series, occurrence, earlier)) skipped++;
    }
  }
  return skipped;
}

/* ── What a day was skipped for ─────────────────────────────────────────────── */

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
  WHERE o.closed_at >= ? OR x.id IN (SELECT value FROM json_each(?)) OR o.todo_id IN (SELECT value FROM json_each(?))
  ORDER BY o.period_start, o.series_id`;

interface Returnable extends Pick<Occurrence, "seriesId" | "periodStart" | "todoId" | "dueAt" | "kind"> {
  from: "backlog" | "blocked";
  earlier: string;
}

/** The later days that wait for any of these Todos, over the orders there are now. */
function daysWaitingFor(ctx: SweepContext, pairs: Map<string, Edge[]>, todoIds: ReadonlySet<string>, days: DaysOf): string[] {
  const made = ctx.db.prepare("SELECT series_id AS seriesId, period_start AS date FROM calendar_occurrences WHERE todo_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...todoIds])) as Array<{ seriesId: string; date: string }>;
  return made.flatMap(({ seriesId, date }) => [...pairs].flatMap(([later, edges]) => edges.filter((edge) => edge.earlier === seriesId).flatMap(() => {
    const waiting = waitingDay(days(later), days(seriesId), date);
    return (waiting === undefined ? undefined : days(later).todoOn(waiting)) ?? [];
  })));
}

function returnOne(ctx: SweepContext, { series, mover, reason }: Release, day: Returnable): boolean {
  const { db } = ctx;
  return commitChangeSet(db, series.owner, mover.author, (set) => {
    try {
      transition(day.todoId, day.from, mover.actor, { undoSkip: day.earlier, detail: { reason, ...mover.detail } });
    } catch (error) {
      if (!(error instanceof TransitionError)) throw error;
      logger.warn(`[calendar] could not bring back the skipped occurrence ${day.todoId}: ${error.message}`);
      return false;
    }
    set.record("series", series.id, { board: series.board, skipped: day.todoId }, { board: series.board, todoId: day.todoId }, reason);
    return true;
  });
}

/** What says whether a day returns, read once for all of them. */
interface Returns {
  pairs(): Map<string, Edge[]>;
  days: DaysOf;
  asked: Asked;
}

interface Release extends Releaser {
  series: Series;
}

/** The repeat a closed day returns to, whose move that is and why, or undefined when it stays skipped. */
function releaseOf(ctx: SweepContext, day: Returnable, { pairs, days, asked }: Returns): Release | undefined {
  if (day.kind === "skippable" && Date.parse(day.dueAt) <= ctx.now) return undefined;
  const series = readSeries(ctx.db, day.seriesId);
  if (!series || series.endedAt !== null || !movable(ctx, series)) return undefined;
  const matched = matchedTodos(days, series.id, pairs().get(series.id), day.periodStart);
  if (skippedBy(ctx.db, matched, day.todoId) !== undefined) return undefined;
  const releaser = releaserOf(ctx.db, series, [day.earlier, ...matched.map(({ todoId }) => todoId)], asked);
  return releaser && { series, ...releaser };
}

/**
 * Bring back what was skipped only because of a Todo that is open again, or done, whatever has become of the order since:
 * not a day another earlier one of it would skip again, nor one of a repeat that was deleted. A skippable day whose period
 * is over stays skipped too, as the calendar would only skip it again. Days closed in the last fortnight are looked at, and
 * those matched with a Todo in `raised`, to which each day brought back is added.
 */
function bringBack(ctx: SweepContext, raised: Set<string>, changedBy: ChangeAuthor | undefined): number {
  let known: Map<string, Edge[]> | undefined;
  const returns: Returns = { pairs: () => (known ??= pairsBelow(ctx, undefined)), days: daysReader(ctx), asked: { raised, changedBy } };
  const waiting = raised.size === 0 ? [] : daysWaitingFor(ctx, returns.pairs(), raised, returns.days);
  const since = new Date(ctx.now - LOOK_BACK_MS).toISOString();
  const days = ctx.db.prepare(RETURNABLE_SQL).all(since, JSON.stringify([...raised]), JSON.stringify(waiting)) as Returnable[];
  let returned = 0;
  for (const day of days) {
    const release = releaseOf(ctx, day, returns);
    if (!release || !returnOne(ctx, release, day)) continue;
    raised.add(day.todoId);
    returned++;
  }
  return returned;
}

/**
 * Bring back what is free already, the whole of a chain, before a change to an order or a repeat: what the look after it
 * finds is what it released.
 */
export function bringBackBefore(ctx: SweepContext): void {
  const raised = new Set<string>();
  while (bringBack(ctx, raised, undefined) > 0);
}

/**
 * Skip and bring back until every pair is as it should be: a chain is followed in the same call. A day is skipped for a
 * cancelled Todo and brought back for one that is not, so no move here is ever taken back by the next.
 */
export function settlePairs(ctx: SweepContext, moves: PairMoves, scope: SettleScope = {}): Settled {
  datePairs(ctx);
  const settled: Settled = { skipped: 0, broughtBack: 0 };
  const raised = new Set(scope.raisedBy === undefined ? [] : [scope.raisedBy]);
  for (;;) {
    const broughtBack = bringBack(ctx, raised, scope.changedBy);
    const skipped = skipLater(ctx, moves, scope);
    settled.broughtBack += broughtBack;
    settled.skipped += skipped;
    if (broughtBack + skipped === 0) return settled;
  }
}
