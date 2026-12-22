import type { BlockWire, BusyWire, ChangeImageWire, OverrideWire, RecentChangeWire, ScheduleWire } from "@/lib/calendar-api"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { ANY_TIME_FLEX, flexWords } from "@/lib/preferred-time"
import type { Viewer } from "@/routes/todos/util"
import { overrideText } from "../editors/override"
import { busyName } from "../labels"
import { clock, clockRange, DAY_MIN, dayMonth, weekdayShort, zoned } from "../time"
import { countOf } from "./run-text"

/* What somebody else changed on the calendar, in words (FR-072). A change carries what it was about as it stood
 * before and after, so a row can say where it was and where it went. */

export interface ChangeWords { title: string; from?: string; to: string }

/** The reader's zone, and the calendar's own, where its whole days begin and end. */
export interface Zones { zone: string; calendar: string }

type Images = Pick<RecentChangeWire, "before" | "after">

const dayText = (day: string): string => `${weekdayShort(day)} ${dayMonth(day)}`
const instantText = (instant: string, zone: string): string => {
  const at = zoned(instant, zone)
  return `${dayText(at.day)}, ${clock(at.minute)}`
}

/** `Fri 6 Mar, 10:00–11:00`: the list goes back further than the week on screen, so the month is said. */
function spanText({ start, end }: { start: string; end: string }, zone: string): string {
  const [from, to] = [zoned(start, zone), zoned(end, zone)]
  return `${dayText(from.day)}, ${clockRange(from.minute, to.day === from.day ? to.minute : DAY_MIN)}`
}

function busyTime(busy: BusyWire, { zone, calendar }: Zones): string {
  if (!busy.allDay) return spanText(busy, zone)
  const [first, last] = [zoned(busy.start, calendar).day, zoned(Date.parse(busy.end) - 1, calendar).day]
  return `${dayText(first)}${last === first ? "" : ` to ${dayText(last)}`}, all day`
}

const differs = (before: unknown, after: unknown): boolean => JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)

/** Where a thing was and went: added, removed, moved, or left in place with `rest` changed about it. */
function moveWords(from: string | undefined, to: string | undefined, rest: string[]): Omit<ChangeWords, "title"> {
  if (to === undefined) return { from, to: "Removed" }
  if (from === undefined) return { to: `Added · ${to}` }
  if (from === to) return { to: rest.join(" · ") || "Changed" }
  return { from, to: [to, ...rest].join(" · ") }
}

function blockWords({ before, after }: Images, zone: string): Omit<ChangeWords, "title"> {
  const [was, is] = [before, after] as unknown as [BlockWire | null, BlockWire | null]
  const rest = was && is ? [
    was.pinned !== is.pinned && (is.pinned ? "Pinned" : "Unpinned"),
    was.doneMin !== is.doneMin && `${formatMinutes(is.doneMin)} done, was ${formatMinutes(was.doneMin)}`,
  ].filter((part): part is string => part !== false) : []
  return moveWords(was ? spanText(was, zone) : undefined, is ? spanText(is, zone) : undefined, rest)
}

/** What happened to the note, without saying it: it is the person's to read in the editor. An image from before notes has none. */
function noteText(was: BusyWire, is: BusyWire): string | false {
  const [before, after] = [was.note ?? null, is.note ?? null]
  if (before === after) return false
  return before === null ? "Note added" : after === null ? "Note removed" : "Note changed"
}

/** A repeat that only lost or got back days says which; anything else about it says that it changed. */
function repeatText(was: BusyWire, is: BusyWire): string | false {
  const [before, after] = [was.repeat, is.repeat]
  if (!differs(before, after)) return false
  if (!before || !after || differs({ ...before, except: undefined }, { ...after, except: undefined })) return "Repeat changed"
  const lost = (after.except ?? []).filter((day) => !before.except?.includes(day))
  const back = (before.except ?? []).filter((day) => !after.except?.includes(day))
  const days = (named: string[]) => named.map(dayText).join(", ")
  return [lost.length && `Freed ${days(lost)}`, back.length && `Restored ${days(back)}`].filter(Boolean).join(" · ")
}

function busyParts(was: BusyWire, is: BusyWire): string[] {
  const buffers = ({ bufferBeforeMin, bufferAfterMin }: BusyWire) => [bufferBeforeMin, bufferAfterMin]
  return [
    was.title !== is.title && `Was “${busyName(was)}”`,
    noteText(was, is),
    repeatText(was, is),
    differs(buffers(was), buffers(is)) && "Buffers changed",
  ].filter((part): part is string => part !== false)
}

function busyWords({ before, after }: Images, zones: Zones): ChangeWords {
  const [was, is] = [before, after] as unknown as [BusyWire | null, BusyWire | null]
  const moved = moveWords(was ? busyTime(was, zones) : undefined, is ? busyTime(is, zones) : undefined, was && is ? busyParts(was, is) : [])
  return { title: busyName((is ?? was)!), ...moved }
}

function overrideWords({ before, after }: Images): ChangeWords {
  const [was, is] = [before, after] as unknown as [OverrideWire | null, OverrideWire | null]
  const text = (override: OverrideWire | null): string => {
    if (!override) return "Usual hours"
    return override.kind === "block" ? `Open ${override.ranges.map(([from, to]) => `${from}–${to}`).join(", ")}` : overrideText(override)
  }
  return { title: dayText((is ?? was)!.date), from: text(was), to: text(is) }
}

function scheduleWords({ before, after }: Images): ChangeWords {
  const [was, is] = [before, after] as unknown as [ScheduleWire | null, ScheduleWire | null]
  const title = `Schedule “${(is ?? was)!.name}”`
  if (!was || !is) return { title, to: is ? "Added" : "Removed" }
  const parts = [
    was.name !== is.name && `Was “${was.name}”`, differs(was.weekly, is.weekly) && "Hours changed", differs(was.timeZone, is.timeZone) && "Time zone changed",
  ].filter(Boolean)
  return { title, to: parts.join(" · ") || "Changed" }
}

/* ── A Todo's scheduling fields ─────────────────────────────────────────────── */

type Show = (value: unknown, image: ChangeImageWire, zone: string) => string

const minutes: Show = (value) => (typeof value === "number" ? formatMinutes(value) : "none")
const onOff: Show = (value) => (value ? "on" : "off")

const FIELDS: Record<string, { label: string; show?: Show }> = {
  owner: { label: "Moved between calendars" },
  estimateMin: {
    label: "Estimate",
    show: (value, image, zone) => `${value && image.estimateKind && image.estimateKind !== "confirmed" ? "~" : ""}${minutes(value, image, zone)}`,
  },
  progressMin: { label: "Done", show: minutes },
  autoSchedule: { label: "Auto-schedule", show: onOff },
  minChunkMin: { label: "Minimum chunk", show: minutes },
  noChunks: { label: "No chunks", show: onOff },
  scheduleId: { label: "Its schedule changed" },
  deadlineKind: { label: "Deadline", show: (value) => String(value) },
  fixedStart: { label: "Fixed time", show: (value, _image, zone) => (typeof value === "string" ? instantText(value, zone) : "none") },
  fixedDurationMin: { label: "Fixed length", show: minutes },
  preferredTime: { label: "Preferred time", show: (value, image) => (typeof value === "string" ? (image.preferredFlexMin === ANY_TIME_FLEX ? "any time that day" : `around ${value}`) : "none") },
  preferredFlexMin: { label: "Preferred time may move by", show: (value) => (typeof value === "number" ? flexWords(value).replace(/^give or take /, "") : "none") },
  dailyCapMin: { label: "Most in a day", show: minutes },
}

function fieldText(key: string, { before, after }: Images, zone: string): string | null {
  const field = FIELDS[key]
  if (!field) return null
  if (!field.show || !after) return field.label
  const is = field.show(after[key], after, zone)
  return before ? `${field.label} ${field.show(before[key], before, zone)} → ${is}` : `${field.label} ${is}`
}

/** Whether it says a repeating Todo made this one. */
const isMade = ({ entity, source, before, after }: RecentChangeWire): boolean =>
  entity === "todo_schedule" && source === "api" && !before && Boolean(after?.seriesId)

/** A Todo made by a repeating one or from an event, with the time it is fixed at and no more: a repeating one makes one a period. */
function madeText(by: string, images: Images, zone: string): string {
  return [by, images.after?.fixedStart ? fieldText("fixedStart", images, zone) : null].filter(Boolean).join(" · ")
}

/** Whether it says a Todo was made from a Google event. */
const isFromEvent = ({ before, after }: Images): boolean => !before && after?.fromEvent === true

function madeBy(images: Images): string | null {
  if (isFromEvent(images)) return "Made from a Google event"
  return !images.before && images.after?.seriesId ? "Added by its repeating Todo" : null
}

function fieldsText(images: Images, zone: string): string {
  const made = madeBy(images)
  if (made) return madeText(made, images, zone)
  const texts = Object.keys(images.after ?? images.before ?? {}).map((key) => fieldText(key, images, zone)).filter(Boolean)
  if (texts.length > 0) return texts.join(" · ")
  return images.after && "estimateKind" in images.after ? `Estimate ${String(images.after.estimateKind ?? "cleared")}` : "Scheduling changed"
}

/* ── A row ──────────────────────────────────────────────────────────────────── */

/** A repeating Todo made, edited or deleted, or one of its Todos skipped or closed with it, which is then the Todo the change names. */
function seriesWords({ before, after, title }: Images & Pick<RecentChangeWire, "title">): ChangeWords {
  const { template, skipped, closedWithSeries, ended } = (after ?? before ?? {}) as { template?: { title: string }; skipped?: string; closedWithSeries?: string; ended?: boolean }
  const said = template?.title ?? title ?? "A repeating Todo"
  if (skipped) return { title: said, to: "Skipped" }
  if (closedWithSeries) return { title: said, to: "Closed with its repeating Todo" }
  if (ended) return { title: said, to: "Deleted" }
  return { title: said, to: before ? "Changed" : "Added" }
}

/** What was done with a Google event: whether planning counts it, or whether a Todo follows it. */
function eventWords({ after, title }: Images & Pick<RecentChangeWire, "title">): ChangeWords {
  const said = title ?? "A Google event"
  if (after && "ignored" in after) return { title: said, to: after.ignored ? "Google event ignored when planning" : "Google event counted again when planning" }
  return { title: said, to: after?.todoId ? "Linked to its Google event again" : "Unlinked from its Google event" }
}

export function changeWords(change: RecentChangeWire, zones: Zones): ChangeWords {
  const title = change.title ?? ""
  switch (change.entity) {
    case "block": return { title, ...blockWords(change, zones.zone) }
    case "todo_schedule": return { title, to: fieldsText(change, zones.zone) }
    case "busy": return busyWords(change, zones)
    case "override": return overrideWords(change)
    case "schedule": return scheduleWords(change)
    case "series": return seriesWords(change)
    case "event": return eventWords(change)
    case "config": return { title: "The scheduler's config file", to: "Edited" }
  }
}

const AUTOMATIC = { placer: "The planner", run: "The scheduler", sync: "Google Calendar" } as const

/** Who changed it, when that was no person or employee. */
export const automaticWho = ({ source }: RecentChangeWire): string | null => (source in AUTOMATIC ? AUTOMATIC[source as keyof typeof AUTOMATIC] : null)

/** Who to name when that was no person or employee: those, and the calendar itself, which makes and skips the Todos of a
 *  repeating one. Its rows stand alone and say how to put them right, as a person's do. */
export const namedWho = (change: RecentChangeWire): string | null => automaticWho(change) ?? (change.source === "api" ? "The calendar" : null)

/** Nothing here puts these back: a file is edited by hand, and a Todo's link to its repeating one is the gateway's. */
function isOtherKind({ entity, before }: RecentChangeWire): boolean {
  return entity === "config" || (entity === "todo_schedule" && (!before || "seriesId" in before))
}

/** Undoing one could make or remove real Todos, so it is put right by hand. */
function seriesWayBack({ after }: RecentChangeWire, viewer: Viewer): string {
  if (after?.skipped) return "A skip can't be undone here. To bring it back, reopen the Todo."
  // A member may open a skipped Todo again, and not one closed with its repeating one.
  if (after?.closedWithSeries) return `Can't be undone here. Make the repeating Todo again${viewer === "operator" ? ", or reopen just this Todo" : ""}.`
  if (after?.ended) return "A deleted repeating Todo can't be brought back. Make it again."
  return "Can't be undone here. Edit the repeating Todo instead."
}

/** Why a person's or an employee's change has no Undo. */
export function whyNotUndoable(change: RecentChangeWire, viewer: Viewer): string {
  if (change.entity === "series") return seriesWayBack(change, viewer)
  if (change.entity === "todo_schedule" && isFromEvent(change)) return "Can't be undone here. Unlink the event if it still has one, and close the Todo if you don't want it."
  if (change.entity === "event" && change.todoId) return "Can't be undone: the event or its Todo has changed since, or it was undone already."
  if (isOtherKind(change)) return "This kind of change can't be undone here."
  return change.entity === "block"
    ? "Can't be undone: it has changed since or was undone already, or its Todo is closed or on another calendar."
    : "Can't be undone: it has changed since or was undone already."
}

export type RecentRow =
  | { kind: "one"; change: RecentChangeWire }
  /** What the planner, a run or the sync did in one go, or the Todos repeating ones made one after another. */
  | { kind: "set"; changes: RecentChangeWire[] }

const sameSet = (a: RecentChangeWire, b: RecentChangeWire): boolean => a.at === b.at && a.actor === b.actor && a.source === b.source

/** Whether a change goes in the row of the one before it. */
const folds = (last: RecentChangeWire, change: RecentChangeWire): boolean =>
  (isMade(last) && isMade(change)) || (automaticWho(change) !== null && sameSet(last, change))

/**
 * The changes, newest first, with what one automatic pass did as one row: it may move every block there is. So are the
 * Todos repeating ones made with nothing else in between, whenever each was made: there is one a period for every one.
 */
export function recentRows(changes: readonly RecentChangeWire[]): RecentRow[] {
  const sets: RecentChangeWire[][] = []
  for (const change of changes) {
    const last = sets[sets.length - 1]
    if (last && folds(last[0]!, change)) last.push(change)
    else sets.push([change])
  }
  return sets.map((set) => (set.length === 1 ? { kind: "one", change: set[0]! } : { kind: "set", changes: set }))
}

/** `2 blocks added, 1 moved, 1 other change`, or `3 Todos added by repeating Todos` */
export function setText(changes: readonly RecentChangeWire[]): string {
  if (changes.every(isMade)) return `${countOf(changes.length, "Todo")} added by repeating Todos`
  const blocks = changes.filter((change) => change.entity === "block")
  const counts = [
    ["added", blocks.filter((change) => !change.before).length],
    ["moved", blocks.filter((change) => change.before && change.after).length],
    ["removed", blocks.filter((change) => !change.after).length],
  ] as const
  const said = counts.filter(([, count]) => count > 0).map(([verb, count], index) => `${index === 0 ? countOf(count, "block") : count} ${verb}`)
  const others = changes.length - blocks.length
  return [...said, ...(others > 0 ? [countOf(others, "other change")] : [])].join(", ")
}
