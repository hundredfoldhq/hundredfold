import type { HookActor } from "../../board-hooks/types.js";
import type { CalendarHookEvent } from "../../shared/board-hooks-config.js";
import type { CalendarChange, CommittedSet } from "../changes.js";

/**
 * What a committed change set means for board hooks (research R8): which calendar events it is, once each however many
 * rows it wrote. The entries still carry titles and reasons; `payload.ts` decides what each hook may be told.
 */

export type DeadlineState = "on_track" | "at_risk" | "will_miss" | "missed";

export type RawEntry =
  | { entity: "block"; blockId: string; ops: string[]; todoId: string; start: string; end: string; from: { start: string; end: string } | null; pinned: boolean; reason: string | null }
  | { entity: "busy"; id: string; op: "added" | "removed" | "changed"; kind: "unavailable" | "block" | "event"; title: string | null; start: string; end: string; allDay: boolean }
  | { entity: "override"; date: string; op: "added" | "removed" | "changed"; kind: string | null }
  | { entity: "deadline"; todoId: string; from: DeadlineState | null; to: DeadlineState | null };

export interface RawEvent {
  event: CalendarHookEvent;
  eventId: string;
  at: string;
  owner: string;
  /** Who made the change, as the change rows record it. */
  actor: string;
  /** The session that made it, when one did. */
  sessionId?: string;
  /** Whoever is behind it, when `actor` does not say: those the placer was settling changes for, or who a sync's changes are. */
  causes: readonly HookActor[];
  summary: (entries: number) => string;
  entries: RawEntry[];
  /** Whose words `reason`s are: the run behind them, when one wrote them. */
  runId: string | null;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const flag = (value: unknown): boolean => value === true || value === 1;
const opOf = (change: CalendarChange): "added" | "removed" | "changed" => (change.before === null ? "added" : change.after === null ? "removed" : "changed");

const pinnedIn = (image: CalendarChange["before"]): boolean => image !== null && flag(image.pinned);
const movedBetween = (before: CalendarChange["before"], after: CalendarChange["after"]): boolean =>
  before !== null && after !== null && (before.start !== after.start || before.end !== after.end);

/** What was done to a block: pinned or unpinned (a block deleted while pinned is unpinned), and moved. */
function opsOf(before: CalendarChange["before"], after: CalendarChange["after"]): string[] {
  return [
    ...(pinnedIn(after) && !pinnedIn(before) ? ["pinned"] : []),
    ...(pinnedIn(before) && !pinnedIn(after) ? ["unpinned"] : []),
    ...(movedBetween(before, after) ? ["moved"] : []),
  ];
}

function blockEntry(change: CalendarChange): Extract<RawEntry, { entity: "block" }> | undefined {
  const { before, after } = change;
  const now = after ?? before;
  const ops = opsOf(before, after);
  if (!now || ops.length === 0) return undefined;
  const moved = ops.includes("moved");
  return {
    entity: "block", blockId: change.entityId, ops, todoId: String(now.todoId ?? ""),
    start: String(now.start), end: String(now.end), pinned: pinnedIn(after),
    from: moved ? { start: String(before!.start), end: String(before!.end) } : null,
    reason: change.reason,
  };
}

function busyEntry(change: CalendarChange): Extract<RawEntry, { entity: "busy" }> {
  const now = change.after ?? change.before!;
  // The note is not told to a hook: it is a person's own why, and a hook is told what happened, not why.
  const kind = now.kind === "block" || now.kind === "event" ? now.kind : "unavailable";
  return { entity: "busy", id: change.entityId, op: opOf(change), kind, title: text(now.title), start: String(now.start), end: String(now.end), allDay: flag(now.allDay) };
}

function overrideEntry(change: CalendarChange): Extract<RawEntry, { entity: "override" }> {
  const now = change.after ?? change.before!;
  return { entity: "override", date: String(now.date ?? change.entityId), op: opOf(change), kind: text(now.kind) };
}

/** Whether a busy block was, or now is, all-day (or timed): one turned into the other is a change to both. */
const wasOrIs = (change: CalendarChange, allDay: boolean): boolean =>
  change.entity === "busy" && [change.before, change.after].some((image) => image !== null && flag(image.allDay) === allDay);

/** A Block time is one stretch of one day: for hooks and run triggers it is a change to the day, as the override it replaces was. */
const wasOrIsBlockTime = (change: CalendarChange): boolean =>
  change.entity === "busy" && [change.before, change.after].some((image) => image !== null && image.kind === "block");

/** A change to a day is Days off (an all-day busy block), a Block time, or a day override that closes part of it. */
const isDayChange = (change: CalendarChange): boolean => change.entity === "override" || wasOrIs(change, true) || wasOrIsBlockTime(change);

/** Counted once it is known which entries a hook is told, so the count gives away none that it is not. */
const counted = (word: string, after = "") => (entries: number): string => `${entries} ${word}${entries === 1 ? "" : "s"}${after}`;

/** The calendar events one committed set stands for. The placer's own writes are the calendar keeping itself valid, and fire none. */
export function eventsOfSet(set: CommittedSet): RawEvent[] {
  if (set.source === "placer") return [];
  const events: RawEvent[] = [];
  const add = (event: CalendarHookEvent, changes: CalendarChange[], entries: RawEntry[], summary: RawEvent["summary"]) => {
    if (entries.length === 0) return;
    const first = changes[0]!;
    events.push({
      event, eventId: first.id, at: first.at, owner: set.owner, actor: first.actor, sessionId: set.sessionId, causes: [], summary, entries,
      runId: first.actor.startsWith("run:") ? first.actor.slice("run:".length) : null,
    });
  };
  const timeOff = set.changes.filter((change) => isDayChange(change));
  add("calendar.time_off_changed", timeOff, timeOff.map((change) => (change.entity === "override" ? overrideEntry(change) : busyEntry(change))),
    counted("day change"));
  const busy = set.changes.filter((change) => wasOrIs(change, false) && !wasOrIsBlockTime(change));
  add("calendar.busy_changed", busy, busy.map(busyEntry), counted("busy block change"));
  const blocks = set.changes.filter((change) => change.entity === "block");
  const entries = blocks.flatMap((change) => blockEntry(change) ?? []);
  add("calendar.block_changed", blocks, entries, counted("work block change"));
  return events;
}

/** A sync that brought changes in from Google, or a change here to what is read from it; `cause` is who made them. */
export function syncedEvent(owner: string, at: string, cause: HookActor): RawEvent {
  return { event: "calendar.synced", eventId: `sync_${Date.parse(at)}_${owner}`, at, owner, actor: "google", causes: [cause], summary: () => "Google Calendar changes were synced", entries: [], runId: null };
}

/** Todos whose deadline entered or left the at-risk list (`at_risk`, `will_miss`) when the calendar was last placed. */
export function atRiskEvent(owner: string, at: string, moves: ReadonlyArray<{ todoId: string; from: DeadlineState | null; to: DeadlineState | null }>, causes: readonly HookActor[]): RawEvent {
  return {
    event: "calendar.at_risk_changed", eventId: `risk_${Date.parse(at)}_${owner}`, at, owner, actor: "placer", causes,
    summary: counted("deadline", " changed in the at-risk list"),
    entries: moves.map((move) => ({ entity: "deadline" as const, ...move })), runId: null,
  };
}
