import { createHmac, randomBytes } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { notifyOperatorChannel } from "../sessions/operator-notification.js";
import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { onCalendarChanges } from "./changes.js";
import { doneAhead } from "./done-ahead.js";
import { personSlots, Visibility } from "./privacy/readable.js";
import { listBusy, readOverride } from "./placement-store.js";
import { intersect, merge, subtract, type Span } from "./placer/intervals.js";
import { expandBusy } from "./placer/repeat.js";
import { ownerSettings } from "./runs/config.js";
import { listSchedules, ownerTimeZone, readCalendarOwner, type CalendarConfigSource } from "./store.js";
import { MINUTE_MS, addDays, clockMin, formatClock, localDate, wallTime, weekdayOf, zonedInstant, zoneOf } from "./time.js";

/**
 * Block-start notifications and the daily plan (FR-037, call C13). Both are off by default, per calendar, in the
 * owner's config file (`notify`). A notice goes to its owner alone: in the app, where the web shows it and, in the
 * mobile shell, presents it as a phone notification; and, for the operator's calendar only, through the operator's
 * connector. A member's notice never goes out through it.
 *
 * Nothing polls. The one timer is set for the next moment any notice falls due, and set again whenever a calendar
 * changes, so with every `notify` off, or the calendar off, nothing is armed and nothing is sent. What has been told is
 * kept in `calendar_notices`: a restart, or a block placed again at the time it was told for, does not tell twice.
 *
 * Told means it got there. Whoever has the app alone is told once it is open (`plan` is called as a socket joins), and
 * what the connector did not take is tried again, each while there is still use in it (`START_GRACE_MS`, `PLAN_GRACE_MS`).
 * The two ways do not wait for each other: an open app shows a notice when it falls due, whatever the connector does.
 */

export type Notify = typeof notifyOperatorChannel;

export interface Notice {
  kind: "block_start" | "daily_plan";
  title: string;
  body: string;
  /** The same for the same notice, so one that arrives twice is shown once. It names nothing. */
  key: string;
  /** The instant it is about: a block's start, or the plan's. */
  at: string;
}

/** A notice as the phone is told of it ahead of time: the in-app notice, and when to show it. */
export interface UpcomingNotice extends Notice {
  /** When it falls due: a block's start less the lead, or the start of the working day for the plan. */
  dueAt: string;
}

/** How far ahead the phone is told: it has to hold each one, and the phone's own limit on those is 64 (iOS). */
export const UPCOMING_HORIZON_MS = 48 * 60 * MINUTE_MS;
export const UPCOMING_MAX = 40;

export interface CalendarNoticesOptions {
  config: () => CalendarConfigSource;
  emit: (payload: { entity: "calendar"; owner: string; kind: "notice"; notice: Notice }) => void;
  notify?: Notify;
  /** Whether the operator's connector has somewhere to send these; taken as so when not given. Without it, they have the app alone. */
  hasChannel?: () => boolean;
  /** Whether this owner has the app open, so that what is emitted reaches them; taken as so when not given. */
  reaches?: (owner: string) => boolean;
  now?: () => number;
  /** Where the owners' config files are; the instance home. */
  home?: string;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** A plan still goes out this long after the working day starts, as when the gateway was restarted a little after. */
export const PLAN_GRACE_MS = 60 * MINUTE_MS;
/** A block start still goes out this long after it, so that one asked for at the start itself (a lead of 0) is told. */
export const START_GRACE_MS = MINUTE_MS;
/** How long one the connector did not take waits, or a calendar whose notice could not be recorded: longer each time, up to the second of these. */
const RETRY_MS = 15_000;
const MAX_RETRY_MS = 5 * MINUTE_MS;
/** Planned a day ahead, so the one after a restart over midnight is not missed. */
const PLAN_DAYS = 2;
/** Blocks looked at for each calendar when finding the next one to tell. */
const BLOCKS_AHEAD = 40;
const MAX_TIMER_MS = 2 ** 31 - 1;
const KEEP_NOTICES_MS = 3 * 24 * 60 * MINUTE_MS;
const PLAN_LINES = 10;

interface Candidate {
  owner: string;
  kind: Notice["kind"];
  /** What it is for: a Todo and its start, or a date. Kept here and in `calendar_notices`, never sent. */
  key: string;
  dueAt: number;
  /** What a log may call it: ids and dates, never a title. */
  about: string;
  build: () => Omit<Notice, "key"> | undefined;
}

/** Waiting to be tried again, after `failures` in a row. */
interface Retry { until: number; failures: number }
/** A notice the connector did not take, and whether its owner has seen it in the app. */
interface Unsent extends Retry { shown: boolean }

const idOf = ({ owner, kind, key }: Pick<Candidate, "owner" | "kind" | "key">): string => JSON.stringify([owner, kind, key]);

const SECRET = randomBytes(32);
/** A key without the Todo in it, nor one to be found by trying them: its owner may not be one who can read that Todo. */
const opaque = (candidate: Candidate): string => createHmac("sha256", SECRET).update(idOf(candidate)).digest("hex").slice(0, 16);

/** A day's clock ranges in `zone`, in minutes since the epoch. */
const spansOn = (date: string, ranges: ReadonlyArray<readonly [string, string]>, zone: string): Span[] =>
  ranges.map(([from, to]) => ({ start: zoneOf(zone).at(date, clockMin(from)), end: zoneOf(zone).at(date, clockMin(to)) }));

/** A Todo there is still something to tell of: a closed one's block stays until the calendar is next repaired. */
function openTodo(todoId: string): WorkItem | undefined {
  const item = getWorkItem(todoId);
  return item && item.status !== "done" && item.status !== "cancelled" ? item : undefined;
}

const clockIn = (instant: number, zone: string): string => {
  const wall = wallTime(instant, zone);
  return formatClock(wall.hour * 60 + wall.minute);
};

/** The person slots a calendar's owner holds; none for a calendar whose user is gone or disabled. */
function slotsOf(db: DatabaseType, owner: string): string[] {
  if (owner === OPERATOR_ASSIGNEE) return personSlots(db, undefined);
  const userId = memberIdOf(owner);
  return userId ? personSlots(db, userId) : [];
}

export class CalendarNotices {
  private timer: unknown;
  private stopListening: (() => void) | undefined;
  private stopped = false;
  /** Calendars whose notices could not be recorded. */
  private readonly holds = new Map<string, Retry>();
  private readonly unsent = new Map<string, Unsent>();

  constructor(private readonly options: CalendarNoticesOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private enabled(): boolean {
    return calendarOn(this.options.config());
  }

  /** Follow the calendars from now on: what a change moves is told for its new time. */
  start(): void {
    this.stopped = false;
    this.stopListening ??= onCalendarChanges(() => this.plan());
    this.plan();
  }

  stop(): void {
    this.stopped = true;
    this.stopListening?.();
    this.stopListening = undefined;
    this.disarm();
  }

  private disarm(): void {
    if (this.timer === undefined) return;
    (this.options.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout)))(this.timer);
    this.timer = undefined;
  }

  /** Every notice that may still be told, from the calendars that have asked for them. */
  private candidates(db: DatabaseType): Candidate[] {
    if (!this.enabled()) return [];
    const config = this.options.config();
    const now = this.now();
    const owners = db.prepare("SELECT owner FROM calendar_owners WHERE enabled = 1 ORDER BY owner").pluck().all() as string[];
    return owners.flatMap((owner) => {
      const { notify } = ownerSettings(owner, this.options.home);
      if ((!notify.blockStart && !notify.dailyPlan) || slotsOf(db, owner).length === 0) return [];
      const zone = ownerTimeZone(db, owner, config);
      return [
        ...(notify.blockStart ? this.blockCandidates(db, owner, zone, notify.leadMin, now) : []),
        ...(notify.dailyPlan ? this.planCandidates(db, owner, zone, now) : []),
      ];
    });
  }

  /**
   * When there is next something to do about a notice: `now`, or later; undefined while its owner can only be told in
   * the app and has it shut. An open app never waits for the connector.
   */
  private when(candidate: Candidate, now: number): number | undefined {
    const { owner, dueAt } = candidate;
    const at = Math.max(dueAt, this.holds.get(owner)?.until ?? 0);
    if (at > now) return at;
    const unsent = this.unsent.get(idOf(candidate));
    if (!unsent?.shown && this.reaches(owner)) return now;
    return this.connects(owner) ? Math.max(now, unsent?.until ?? 0) : undefined;
  }

  private reaches(owner: string): boolean {
    return this.options.reaches?.(owner) ?? true;
  }

  /** The operator's connector is the operator's: no one else's notice goes through it. */
  private connects(owner: string): boolean {
    return owner === OPERATOR_ASSIGNEE && this.options.notify !== undefined && (this.options.hasChannel?.() ?? true);
  }

  private retryAfter(failures: number): Retry {
    return { until: this.now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** failures), failures: failures + 1 };
  }

  /** Claiming a notice's row is what makes it once: whoever inserts it tells. */
  private claim(db: DatabaseType, { owner, kind, key }: Candidate): boolean {
    return db.prepare("INSERT OR IGNORE INTO calendar_notices (owner, kind, key, sent_at) VALUES (?, ?, ?, ?)")
      .run(owner, kind, key, new Date(this.now()).toISOString()).changes > 0;
  }

  private release(db: DatabaseType, { owner, kind, key }: Candidate): void {
    db.prepare("DELETE FROM calendar_notices WHERE owner = ? AND kind = ? AND key = ?").run(owner, kind, key);
  }

  /** Told, with nothing left to do: one shown in the app that the connector has yet to take is not. */
  private told(db: DatabaseType, owner: string, kind: Notice["kind"], key: string): boolean {
    return !this.unsent.has(idOf({ owner, kind, key })) && db.prepare("SELECT 1 FROM calendar_notices WHERE owner = ? AND kind = ? AND key = ?").get(owner, kind, key) !== undefined;
  }

  private blockCandidates(db: DatabaseType, owner: string, zone: string, leadMin: number, now: number): Candidate[] {
    const rows = db.prepare(
      `SELECT todo_id AS todoId, "start" AS start, "end" AS "end" FROM calendar_work_blocks
        WHERE owner = ? AND "start" > ? AND done_min = 0
          AND NOT EXISTS (SELECT 1 FROM work_items w WHERE w.id = todo_id AND w.status = 'done') ORDER BY "start" LIMIT ?`,
    ).all(owner, new Date(now - START_GRACE_MS).toISOString(), BLOCKS_AHEAD) as Array<{ todoId: string; start: string; end: string }>;
    const seen = new Set<string>();
    return rows.flatMap((row) => {
      const key = `${row.todoId}|${row.start}`;
      if (seen.has(key) || this.told(db, owner, "block_start", key)) return [];
      seen.add(key);
      const dueAt = Date.parse(row.start) - leadMin * MINUTE_MS;
      // One that has closed is not told, nor counted as told: it may be opened again before its block starts.
      if (dueAt <= now && !openTodo(row.todoId)) return [];
      return [{ owner, kind: "block_start" as const, key, dueAt, about: `block start of ${row.todoId}`, build: () => this.blockNotice(db, owner, zone, row) }];
    });
  }

  private blockNotice(db: DatabaseType, owner: string, zone: string, row: { todoId: string; start: string; end: string }): ReturnType<Candidate["build"]> {
    const item = openTodo(row.todoId);
    if (!item) return undefined;
    // The notice is the owner's own, and names what the owner may read: other people's private Todos are busy time.
    const mayRead = new Visibility(db, { kind: "person", slots: slotsOf(db, owner) }).canReadTodo(row.todoId);
    const start = Date.parse(row.start);
    return {
      kind: "block_start", at: row.start,
      title: `Starting at ${clockIn(start, zone)}: ${mayRead ? item.title : "Busy"}`,
      body: `${mayRead ? `${item.id} · ` : ""}until ${clockIn(Date.parse(row.end), zone)}`,
    };
  }

  /**
   * When a calendar's working day starts on `date`, or undefined for a day with no hours. As for the placer, an
   * override is what is left open of the day's hours and adds none, and an all-day busy block is a day off.
   */
  private workdayStart(db: DatabaseType, owner: string, date: string, zone: string): number | undefined {
    const defaultId = readCalendarOwner(db, owner)?.defaultScheduleId;
    const schedule = listSchedules(db, owner).find((entry) => entry.id === defaultId);
    if (!schedule) return undefined;
    const hours = spansOn(date, schedule.weekly[weekdayOf(date)] ?? [], schedule.timeZone ?? zone);
    const override = readOverride(db, owner, date);
    const open = override ? intersect(hours, spansOn(date, override.ranges, zone)) : hours;
    const day = { start: zoneOf(zone).startOfDay(date), end: zoneOf(zone).startOfDay(addDays(date, 1)) };
    const off = expandBusy(listBusy(db, owner).filter((busy) => busy.allDay), zoneOf(zone), day);
    const first = subtract(open, merge(off))[0];
    return first && first.start * MINUTE_MS;
  }

  private planCandidates(db: DatabaseType, owner: string, zone: string, now: number): Candidate[] {
    const today = localDate(now, zone);
    return Array.from({ length: PLAN_DAYS }, (_, index) => addDays(today, index)).flatMap((date) => {
      const start = this.workdayStart(db, owner, date, zone);
      if (start === undefined || now >= start + PLAN_GRACE_MS || this.told(db, owner, "daily_plan", date)) return [];
      return [{ owner, kind: "daily_plan" as const, key: date, dueAt: start, about: `daily plan of ${date}`, build: () => this.planNotice(db, owner, zone, date, start) }];
    });
  }

  private planNotice(db: DatabaseType, owner: string, zone: string, date: string, at: number): ReturnType<Candidate["build"]> {
    const day = { start: zonedInstant(date, "00:00", zone), end: zonedInstant(addDays(date, 1), "00:00", zone) };
    const free = new Set(doneAhead(db, owner, this.now()).map(({ id }) => id));
    const rows = (db.prepare(
      `SELECT id, todo_id AS todoId, "start" AS start, "end" AS "end" FROM calendar_work_blocks
        WHERE owner = ? AND "start" >= ? AND "start" < ? ORDER BY "start"`,
    ).all(owner, new Date(day.start).toISOString(), new Date(day.end).toISOString()) as Array<{ id: string; todoId: string; start: string; end: string }>)
      .filter((row) => !free.has(row.id)).flatMap((row) => { const item = openTodo(row.todoId); return item ? [{ ...row, title: item.title }] : []; });
    const visibility = new Visibility(db, { kind: "person", slots: slotsOf(db, owner) });
    const lines = rows.slice(0, PLAN_LINES).map((row) => {
      const title = visibility.canReadTodo(row.todoId) ? row.title : "Busy";
      return `${clockIn(Date.parse(row.start), zone)}–${clockIn(Date.parse(row.end), zone)} ${title}`;
    });
    if (rows.length > PLAN_LINES) lines.push(`and ${rows.length - PLAN_LINES} more`);
    return {
      kind: "daily_plan", at: new Date(at).toISOString(),
      title: rows.length === 0 ? "Today's plan: nothing planned" : `Today's plan: ${rows.length} block${rows.length === 1 ? "" : "s"}`,
      body: lines.join("\n"),
    };
  }

  /**
   * What `owner` is still to be told in the next two days, as the in-app notices it will be (the same words, and no
   * more of a Todo than the calendar shows its owner), each with when it falls due. For the phone to hold, since a
   * phone's own notification has to be set ahead and cannot ask. Empty when the calendar is off or asks for none.
   */
  upcoming(owner: string): UpcomingNotice[] {
    const db = initDb();
    const now = this.now();
    return this.candidates(db)
      .filter((candidate) => candidate.owner === owner && candidate.dueAt > now && candidate.dueAt <= now + UPCOMING_HORIZON_MS)
      .sort((a, b) => a.dueAt - b.dueAt)
      .flatMap((candidate) => {
        const notice = candidate.build();
        return notice ? [{ ...notice, key: opaque(candidate), dueAt: new Date(candidate.dueAt).toISOString() }] : [];
      })
      .slice(0, UPCOMING_MAX);
  }

  /** Whether `owner` has asked for any notice, and so whether the phone should hold any. */
  asksForNotices(owner: string): boolean {
    const { notify } = ownerSettings(owner, this.options.home);
    return this.enabled() && (notify.blockStart || notify.dailyPlan);
  }

  /** Set the one timer for the next notice that can be told; nothing is set when there is none. */
  plan(): void {
    this.disarm();
    if (this.stopped) return;
    try {
      const now = this.now();
      const times = this.candidates(initDb()).flatMap((candidate) => this.when(candidate, now) ?? []);
      if (times.length === 0) return;
      const wait = Math.min(MAX_TIMER_MS, Math.min(...times) - now);
      const timer = (this.options.setTimer ?? ((run, ms) => {
        const handle = setTimeout(run, ms);
        handle.unref?.();
        return handle;
      }))(() => this.tick(), wait);
      this.timer = timer;
    } catch (error) {
      logger.warn(`[calendar] could not plan notifications: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Tell everything that has fallen due, once each, then plan for the rest. */
  tick(): void {
    this.disarm();
    try {
      const db = initDb();
      const now = this.now();
      db.prepare("DELETE FROM calendar_notices WHERE sent_at < ?").run(new Date(now - KEEP_NOTICES_MS).toISOString());
      const candidates = this.candidates(db);
      const current = new Set(candidates.map(idOf));
      for (const id of this.unsent.keys()) if (!current.has(id)) this.unsent.delete(id);
      for (const candidate of candidates) {
        // Asked of each in turn: one that cannot be recorded holds back the rest of its calendar's.
        if (this.when(candidate, now) === now) this.tell(db, candidate);
      }
    } catch (error) {
      logger.warn(`[calendar] notifications failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.plan();
  }

  /** The owner's account is enabled again: what fell due while it was disabled is let go, and what is ahead is told. */
  resume(owner: string): void {
    try {
      const db = initDb();
      const now = this.now();
      for (const candidate of this.candidates(db)) {
        if (candidate.owner === owner && candidate.dueAt <= now) this.claim(db, candidate);
      }
    } catch (error) {
      logger.warn(`[calendar] could not resume notifications: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.plan();
  }

  private tell(db: DatabaseType, candidate: Candidate): void {
    const { owner } = candidate;
    try {
      const notice = candidate.build();
      const claimed = this.claim(db, candidate);
      this.holds.delete(owner);
      if (!claimed && !this.unsent.has(idOf(candidate))) return;
      if (notice) this.deliver(db, candidate, { ...notice, key: opaque(candidate) });
      else this.unsent.delete(idOf(candidate));
    } catch (error) {
      this.holds.set(owner, this.retryAfter(this.holds.get(owner)?.failures ?? 0));
      logger.warn(`[calendar] a notification could not be told: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private deliver(db: DatabaseType, candidate: Candidate, notice: Notice): void {
    const { owner } = candidate;
    const id = idOf(candidate);
    const before = this.unsent.get(id);
    const inApp = !before?.shown && this.reaches(owner);
    // In the app, to the sockets of the person whose calendar it is and nobody else (calendar/privacy/feed.ts, accounts/member-sockets.ts).
    if (inApp) this.options.emit({ entity: "calendar", owner, kind: "notice", notice });
    const shown = inApp || before?.shown === true;
    if (before && before.until > this.now()) return void (before.shown = shown);
    // While it is on its way it is claimed and not unsent, so nothing sends it a second time.
    this.unsent.delete(id);
    if (!this.connects(owner)) return;
    this.options.notify!(`${notice.title}\n${notice.body}`, (sent) => {
      if (!sent) this.notTaken(db, candidate, { ...this.retryAfter(before?.failures ?? 0), shown });
    }, "calendar", candidate.about);
  }

  /** The connector did not take it: it is tried again by itself, and still to be told after a restart if nobody has seen it. */
  private notTaken(db: DatabaseType, candidate: Candidate, unsent: Unsent): void {
    this.unsent.set(idOf(candidate), unsent);
    try {
      if (!unsent.shown) this.release(db, candidate);
    } catch (error) {
      logger.warn(`[calendar] a notification that was not sent stays recorded as told: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.plan();
  }
}
