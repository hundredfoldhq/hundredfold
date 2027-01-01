import type { HookActor } from "../board-hooks/types.js";
import { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { addWorkItemEventFollower } from "../work-items/board-event-tap.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { onSprintChange } from "../work-items/sprints.js";
import type { WorkItemEvent } from "../work-items/store.js";
import { isPlaced, repairCalendar, type Applied } from "./apply.js";
import { readAttentionSwitch, readHeldTodos } from "./attention.js";
import { readZoneConfig } from "./start-instant.js";
import { CauseLedger } from "./causes.js";
import { onCalendarChanges, readBeforeChanges, type CommittedSet } from "./changes.js";
import { recordTurns } from "./orders/turns.js";
import { causeOfEvent, causeOfSet } from "./hooks/actor.js";
import type { OpenTime } from "./placer/place.js";
import type { PlaceMode } from "./placer/types.js";
import { heldTodoIds } from "./orders/held.js";
import { waitingCalendars } from "./orders/waiting.js";
import { arrivedSince } from "./arrived.js";
import { endOfLogAt, putPlanBack, type Refusal } from "./plan-back.js";
import { timeTaken, type Placing } from "./put-back.js";
import { answeredClose, settleKept } from "./reopen-kept.js";
import type { CalendarConfigSource } from "./store.js";
import { occurrenceOfTodo, SERIES_ACTOR, sweepOneSeries, sweepSeries } from "./series.js";
import { CALENDAR_OF_TODO_SQL } from "./todo-schedule.js";
import { returnBlocksOfReopened } from "./undo-change.js";
import { sendDeadlineWarnings, type Notify } from "./warnings.js";

/**
 * Keeps every calendar valid with no session (plan §2): repair runs shortly after anything it depends on changes,
 * and on a sweep for what only time changes (a block starting, a deadline passing).
 */

export const REPAIR_DEBOUNCE_MS = 300;
/** The longest a steady run of changes may put a repair off: the plan answers any change within about two seconds. */
export const REPAIR_MAX_WAIT_MS = 1_500;
export const REPAIR_SWEEP_MS = 5 * 60_000;

export interface CalendarRepairOptions {
  config: () => CalendarConfigSource;
  now?: () => number;
  debounceMs?: number;
  maxWaitMs?: number;
  notify?: Notify;
  /** Runs with each sweep of the calendars that are on, for what only time changes (the next notification to tell). */
  onSweep?: () => void;
}

/** Calendars a change to a Todo can reach: where its blocks and state are, and where it now is. */
const AFFECTED_SQL = `
  SELECT owner FROM calendar_work_blocks WHERE todo_id = @id
  UNION SELECT owner FROM calendar_deadline_states WHERE todo_id = @id
  UNION SELECT ${CALENDAR_OF_TODO_SQL} AS owner FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
    WHERE work_items.id = @id AND (ts.todo_id IS NOT NULL OR work_items.due_at IS NOT NULL)`;

/** Calendars of a root's open Todos, itself and its sub-Todos. */
const TREE_OWNERS_SQL = `
  SELECT DISTINCT ${CALENDAR_OF_TODO_SQL} FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
   WHERE work_items.root_id = ? AND work_items.status NOT IN ('done', 'cancelled')`;

/** Calendars of the Todos in these sprints (a sub-Todo is in its root's). */
const SPRINT_OWNERS_SQL = `
  SELECT DISTINCT ${CALENDAR_OF_TODO_SQL} FROM work_items LEFT JOIN todo_schedule ts ON ts.todo_id = work_items.id
   WHERE work_items.root_id IN (SELECT work_item_id FROM work_item_sprints WHERE sprint_id IN (SELECT value FROM json_each(?)))
     AND work_items.status NOT IN ('done', 'cancelled')`;

/** When a Todo was closed, for the event that opened it again. */
const CLOSED_AT_SQL = `
  SELECT created_at FROM work_item_events WHERE work_item_id = ? AND kind = 'status_change' AND to_status IN ('done', 'cancelled')
     AND rowid < (SELECT rowid FROM work_item_events WHERE id = ?) ORDER BY rowid DESC LIMIT 1`;

/** The calendars a Todo's blocks were let go or cut on when it was closed, or kept on with their time given up. */
const CLOSED_ON_SQL = `
  SELECT DISTINCT owner FROM calendar_changes
   WHERE entity = 'block' AND source = 'placer' AND json_extract(before, '$.todoId') = @id AND at >= @closedAt
  UNION SELECT owner FROM calendar_work_blocks WHERE todo_id = @id AND "start" >= @closedAt`;

const undoesClose = ({ detail }: WorkItemEvent): boolean => typeof detail?.undoneClose === "string";

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class CalendarRepair {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly latest = new Map<string, NodeJS.Timeout>();
  private readonly sending = new Set<string>();
  private readonly warnings = new Map<string, NodeJS.Immediate>();
  private readonly retry = { after: 0 };
  private readonly unsubscribe: Array<() => void>;
  private sweeping: NodeJS.Timeout | undefined;
  private readonly causes = new CauseLedger("repair");
  /** Todos opened again that have not had their plan put back yet: an undo of a cascade opens several at once. */
  private readonly reopenings: WorkItemEvent[] = [];
  /**
   * What each calendar had open once it was last placed, which tells the next repair what has opened since. Kept in memory: after a
   * restart the first sweep takes it down afresh, and time that opened while the gateway was down stays open until a re-plan.
   */
  private readonly open = new Map<string, OpenTime>();

  constructor(private readonly options: CalendarRepairOptions) {
    readAttentionSwitch(() => this.enabled());
    // A calendar turned off raises no attention, for what is held as for deadlines.
    readHeldTodos(() => (isPlaced(initDb(), OPERATOR_ASSIGNEE, this.options.config())
      ? heldTodoIds(initDb(), OPERATOR_ASSIGNEE, this.options.now?.() ?? Date.now()) : []));
    readZoneConfig(() => this.options.config());
    readBeforeChanges((db, owner) => recordTurns(db, owner, this.options.now?.() ?? Date.now()));
    this.unsubscribe = [
      onCalendarChanges((set) => this.calendarChanged(set)),
      addWorkItemEventFollower((event) => this.todoChanged(event)),
      onSprintChange((sprintIds) => this.sprintChanged(sprintIds)),
    ];
  }

  private enabled(): boolean {
    return calendarOn(this.options.config());
  }

  /** A change to a calendar's rows: that one is repaired, and with a Todo or a repeat, the calendars of what waits for it. */
  private calendarChanged(set: CommittedSet): void {
    // The placer's own writes ask for no repair. Another may still move work (plan §2, Placing again): the next change or sweep does.
    if (set.source === "placer") return;
    const cause = causeOfSet(set);
    this.request(set.owner, cause);
    if (!this.enabled()) return;
    const ids = set.changes.filter(({ entity }) => entity === "todo_schedule" || entity === "series").map(({ entityId }) => entityId);
    for (const owner of waitingCalendars(initDb(), ids)) if (owner !== set.owner) this.request(owner, cause);
  }

  /** A sprint started or closed: the work in it is placed now, or no longer, so every calendar holding any is looked at. */
  private sprintChanged(sprintIds: readonly string[]): void {
    if (!this.enabled()) return;
    const owners = initDb().prepare(SPRINT_OWNERS_SQL).pluck().all(JSON.stringify(sprintIds)) as string[];
    for (const owner of owners) this.request(owner);
  }

  private todoChanged(event: WorkItemEvent): void {
    if (event.kind === "comment_added" || !this.enabled()) return;
    this.occurrenceChanged(event);
    this.reopened(event);
    const db = initDb();
    // Sub-Todos follow their root's sprint, and may be on other calendars.
    const tree = event.kind === "sprint_changed" ? (db.prepare(TREE_OWNERS_SQL).pluck().all(event.workItemId) as string[]) : [];
    const own = db.prepare(AFFECTED_SQL).pluck().all({ id: event.workItemId }) as string[];
    const owners = [...new Set([...own, ...tree, ...waitingCalendars(db, [event.workItemId])])];
    const cause = owners.length > 0 ? causeOfEvent(event) : undefined;
    for (const owner of owners) this.request(owner, cause);
  }

  /**
   * An occurrence of a repeating Todo closing makes room in its series' stack (FR-044), and one opened again takes
   * it back, so the series is looked at now rather than at the next sweep.
   */
  private occurrenceChanged(event: WorkItemEvent): void {
    // The calendar's own closings are the sweep's, which is already making room.
    if (event.kind !== "status_change" || event.actor === SERIES_ACTOR) return;
    if (![event.fromStatus, event.toStatus].some((status) => status === "done" || status === "cancelled")) return;
    // After the status write that raised this has committed.
    setImmediate(() => {
      try {
        const db = initDb();
        const occurrence = occurrenceOfTodo(db, event.workItemId);
        if (occurrence) sweepOneSeries({ db, config: this.options.config(), now: this.options.now?.() ?? Date.now() }, occurrence.seriesId, { raisedBy: event.workItemId });
      } catch (error) {
        logger.warn(`[calendar] could not update the repeating Todo of ${event.workItemId}: ${message(error)}`);
      }
    }).unref?.();
  }

  /** A Todo opened again soon after it was closed: what the calendar moved into its time goes back, as an undo puts it. */
  private reopened(event: WorkItemEvent): void {
    const closed = (status: string | null) => status === "done" || status === "cancelled";
    if (event.kind !== "status_change" || !closed(event.fromStatus) || closed(event.toStatus)) return;
    // After the status write that raised this has committed. The first to wait takes all those raised with it.
    if (this.reopenings.push(event) === 1) setImmediate(() => this.putBackReopened()).unref?.();
  }

  /**
   * Every plan goes back first, then every block an undone close took that is still away, and only then are the calendars
   * repaired: a repair between two of them would place work in time the next one is about to hold again.
   */
  private putBackReopened(): void {
    const events = this.reopenings.splice(0);
    const changed = new Set<string>();
    for (const event of events) this.quietly(event, () => this.putPlansBack(event, changed));
    for (const event of events.filter(undoesClose)) this.quietly(event, () => this.returnBlocks(event, changed));
    for (const event of events) this.quietly(event, () => this.settleKept(event, changed));
    for (const owner of changed) {
      this.open.delete(owner);
      this.runQuietly(owner);
    }
  }

  private quietly({ workItemId }: WorkItemEvent, putBack: () => void): void {
    try {
      putBack();
    } catch (error) {
      logger.warn(`[calendar] could not put back the plan of ${workItemId}: ${message(error)}`);
    }
  }

  private closedAt({ workItemId, id }: WorkItemEvent): string | undefined {
    return initDb().prepare(CLOSED_AT_SQL).pluck().get(workItemId, id) as string | undefined;
  }

  private placing(): Placing {
    return { config: this.options.config(), now: this.options.now?.() ?? Date.now() };
  }

  /** The repair that answered the close is taken back whole, on each calendar it touched, where its time is still free. */
  private putPlansBack(event: WorkItemEvent, changed: Set<string>): void {
    const closedAt = this.closedAt(event);
    if (closedAt === undefined) return;
    const db = initDb();
    const placing = this.placing();
    for (const owner of db.prepare(CLOSED_ON_SQL).pluck().all({ id: event.workItemId, closedAt }) as string[]) {
      const since = endOfLogAt(db, owner, closedAt);
      const answered = answeredClose(db, owner, { todoId: event.workItemId, closedAt }, placing.now);
      const taken: Refusal = (going, repaired, steps) =>
        !answered(steps) || timeTaken(db, owner, going, { arrived: arrivedSince(db, owner, since), besides: repaired }, placing);
      if (putPlanBack(db, owner, since, placing.now, taken) === "back") changed.add(owner);
    }
  }

  /** The Todo's own blocks that are still away go back one by one, those a person placed included. */
  private returnBlocks(event: WorkItemEvent, changed: Set<string>): void {
    const closedAt = this.closedAt(event);
    if (closedAt === undefined) return;
    const owner = returnBlocksOfReopened(initDb(), event.workItemId, closedAt, this.placing());
    if (owner !== undefined) changed.add(owner);
  }

  /** The blocks a done Todo kept hold their time again, or give way to what has taken it since. */
  private settleKept(event: WorkItemEvent, changed: Set<string>): void {
    const closedAt = this.closedAt(event);
    if (closedAt === undefined) return;
    const kept = { todoId: event.workItemId, closedAt, undone: undoesClose(event) };
    for (const owner of settleKept(initDb(), kept, this.placing())) changed.add(owner);
  }

  /**
   * Repair this calendar after a quiet moment; several changes in that time make one repair. Changes that never
   * pause are repaired anyway once the first of them has waited the longest allowed. `cause` is who changed it.
   */
  request(owner: string, cause?: HookActor): void {
    if (this.enabled()) this.causes.note(owner, cause);
    clearTimeout(this.timers.get(owner));
    this.timers.set(owner, this.runAfter(owner, this.options.debounceMs ?? REPAIR_DEBOUNCE_MS));
    if (!this.latest.has(owner)) this.latest.set(owner, this.runAfter(owner, this.options.maxWaitMs ?? REPAIR_MAX_WAIT_MS));
  }

  private runAfter(owner: string, ms: number): NodeJS.Timeout {
    const timer = setTimeout(() => this.runQuietly(owner), ms);
    timer.unref?.();
    return timer;
  }

  private cancel(owner: string): void {
    clearTimeout(this.timers.get(owner));
    clearTimeout(this.latest.get(owner));
    this.timers.delete(owner);
    this.latest.delete(owner);
  }

  private runQuietly(owner: string): void {
    try {
      this.run(owner);
    } catch (error) {
      logger.warn(`[calendar] repair failed for ${owner}: ${message(error)}`);
    }
  }

  /**
   * Repair now, and leave the time that has opened open: for a change that chose where work goes, such as a scheduler run, a
   * lightened day or an undo. Sliding work into the time it left would be undoing it.
   */
  settle(owner: string): Applied | undefined {
    this.open.delete(owner);
    return this.run(owner);
  }

  /** Repair (or plan again) now, filling the time that has opened, then warn of the deadlines that came out at risk. */
  run(owner: string, mode: PlaceMode = "repair"): Applied | undefined {
    // A Todo opened again gets its plan back first: a repair that went before would plan its work again, and the plan then can't go back.
    if (this.reopenings.length > 0) this.putBackReopened();
    this.cancel(owner);
    const db = initDb();
    const config = this.options.config();
    const now = this.options.now?.() ?? Date.now();
    const applied = repairCalendar(db, owner, { config, now, mode, causes: this.causes.held(owner), openBefore: this.open.get(owner) });
    // Only now: a repair that fails is tried again for the same people.
    this.causes.clear(owner);
    if (applied) {
      this.open.set(owner, applied.open);
      this.warnSoon(owner);
      return applied;
    }
    this.open.delete(owner);
    // A calendar turned off raises no attention.
    db.prepare("DELETE FROM calendar_deadline_states WHERE owner = ?").run(owner);
    return undefined;
  }

  /** Warnings place many copies of the calendar to find fixes, so whoever asked for the repair is answered first. */
  private warnSoon(owner: string): void {
    if (this.warnings.has(owner)) return;
    this.warnings.set(owner, setImmediate(() => {
      this.warnings.delete(owner);
      try {
        this.warn(owner);
      } catch (error) {
        logger.warn(`[calendar] could not send the deadline warnings for ${owner}: ${message(error)}`);
      }
    }));
  }

  private warn(owner: string): void {
    const notify = this.options.notify ?? notifyOperatorChannel;
    const context = { db: initDb(), config: this.options.config(), now: this.options.now?.() ?? Date.now(), notify, sending: this.sending, retry: this.retry };
    sendDeadlineWarnings(context, owner);
  }

  /** Run a waiting repair now, so what is about to be read is up to date. */
  flush(owner: string): void {
    if (this.timers.has(owner)) this.runQuietly(owner);
  }

  /** Every calendar turned on; with the instance switch off, no state is left to raise attention. */
  sweep(): void {
    const db = initDb();
    if (!this.enabled()) {
      db.prepare("DELETE FROM calendar_deadline_states").run();
      return;
    }
    // Occurrences come first: what they make and close is then placed in the same pass.
    this.sweepSeriesQuietly();
    const owners = db.prepare("SELECT owner FROM calendar_owners ORDER BY owner").pluck().all() as string[];
    for (const owner of owners) this.runQuietly(owner);
    try {
      this.options.onSweep?.();
    } catch (error) {
      logger.warn(`[calendar] the sweep's follow-up failed: ${message(error)}`);
    }
  }

  private sweepSeriesQuietly(): void {
    try {
      sweepSeries(initDb(), this.options.config(), this.options.now?.() ?? Date.now());
    } catch (error) {
      logger.warn(`[calendar] the repeating Todo sweep failed: ${message(error)}`);
    }
  }

  private sweepQuietly(): void {
    try {
      this.sweep();
    } catch (error) {
      logger.warn(`[calendar] the calendar sweep failed: ${message(error)}`);
    }
  }

  /** The timed sweep, with one right away for what changed while the gateway was down. */
  start(): void {
    this.sweeping = setInterval(() => this.sweepQuietly(), REPAIR_SWEEP_MS);
    this.sweeping.unref?.();
    setImmediate(() => this.sweepQuietly());
  }

  stop(): void {
    clearInterval(this.sweeping);
    for (const owner of [...this.timers.keys()]) this.cancel(owner);
    for (const warning of this.warnings.values()) clearImmediate(warning);
    for (const stop of this.unsubscribe) stop();
  }
}
