import type { AtRiskWire, RunRiskWire, BlockChangeWire, BusyKindWire, BusyWire, DeadlineStateWire, DeadlineWire, FixWire, UnplacedWhy } from "@/lib/calendar-api"
import { cancelledWords, EVERY_DAY, heldState, OUT_OF_ORDER, setAsideWords, shouldFollow, type OrderEnd } from "@/lib/orders"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { clock, clockRange, dayMonth, dayShort, dueDay, dueLabel, todayIn, weekdayShort, zoned } from "./time"

/* The calendar's words. Every state a colour shows is also said here. */

export const DEADLINE_STATE: Record<DeadlineStateWire, string> = {
  on_track: "On track",
  at_risk: "At risk",
  will_miss: "Will miss",
  missed: "Missed",
}

export const UNPLACED_WHY: Record<UnplacedWhy, string> = {
  no_free_time: "No free time",
  beyond_horizon: "Further out than the plan reaches",
  no_schedule: "Its schedule has no hours",
  no_single_slot: "No single gap is long enough",
  sprint_not_started: "Its sprint hasn't started",
  /** Where what it waits for is told, `waitingFor` names it. */
  waiting_for_order: "Waiting for another Todo",
}

/** What is shown where time has no title, or none its reader may have. */
export const UNTITLED = "Busy"

/** What each kind of blocked time is called. All-day ones, of any kind, are Days off. */
export const DAYS_OFF = "Days off"
export const BUSY_KIND_LABEL: Record<BusyKindWire, string> = { unavailable: "Unavailable", block: "Block time", event: "Fixed event" }

type Named = Pick<BusyWire, "kind" | "title" | "allDay">

/** What a kind of blocked time is called, wherever it is told apart: the grid's sub-line, the editor's heading. */
export const busyKindName = (busy: Pick<BusyWire, "kind" | "allDay">): string => (busy.allDay ? DAYS_OFF : BUSY_KIND_LABEL[busy.kind])

/**
 * What blocked time is called on a card or a chip: its title, or with none (or none its reader is shown) what it is.
 * A whole day an earlier release called "Time off" is Days off.
 */
export function busyName(busy: Named): string {
  if (busy.allDay && (busy.title === null || busy.title === "Time off")) return DAYS_OFF
  return busy.title ?? (busy.kind === "block" ? BUSY_KIND_LABEL.block : UNTITLED)
}

/** What a day off is called, by each of the Days off it is in; undefined when it is off by a change of the day, which has no name. */
export const offName = (timeOff: readonly Named[]): string | undefined => [...new Set(timeOff.map(busyName))].join(", ") || undefined

/** What a day says that is off by a change of the day. */
export const NO_TASKS = "No tasks"

const NAMELESS: ReadonlySet<string | undefined> = new Set([undefined, DAYS_OFF, NO_TASKS])

/** A day off in a date's spoken name. */
export const offSpoken = (name: string | undefined): string => (NAMELESS.has(name) ? "day off" : `day off: ${name}`)

const CONFLICT_WITH = { todo: "another block", busy: "busy time", external: "a meeting", override: "time you closed" } as const

type RiskWords = { state: string; detail: string }

type OrderRisk = Extract<AtRiskWire | RunRiskWire, { kind: "held" | "out_of_order" }>

function orderRiskLine(item: OrderRisk, mine: boolean): RiskWords {
  if (item.kind === "held") return { state: heldState(mine), detail: cancelledWords([item.earlier]) }
  return { state: OUT_OF_ORDER, detail: shouldFollow([item.todoId, item.title].filter(Boolean).join(" "), item.earlier) }
}

/** `mine`: whoever reads it may make the choice a held one waits for. */
export function riskLine(item: AtRiskWire | RunRiskWire, zone: string, calendarZone: string, mine = true): RiskWords {
  if (item.kind === "held" || item.kind === "out_of_order") return orderRiskLine(item, mine)
  if (item.kind === "needs_estimate") return { state: "Needs an estimate", detail: "" }
  if (item.kind === "unplaced") return { state: "Not placed", detail: `${UNPLACED_WHY[item.why]} · ${formatMinutes(item.min)} left` }
  if (item.kind === "conflict") return { state: "Conflict", detail: `Overlaps ${CONFLICT_WITH[item.with.kind]}` }
  return deadlineLine(item, zone, calendarZone)
}

function deadlineLine(item: Extract<AtRiskWire, { kind: "deadline" }>, zone: string, calendarZone: string): RiskWords {
  const due = item.dueAt ? dueText(item.dueAt, zone, calendarZone) : ""
  const short = item.shortfallMin > 0 ? `Short by ${formatMinutes(item.shortfallMin)}` : ""
  return { state: DEADLINE_STATE[item.state], detail: [short, due && `${short ? "before" : "due"} ${due}`].filter(Boolean).join(" ") }
}

/** A deadline instant from an at-risk row, which does not say whether it is a whole day: a whole day ends at
 *  midnight where the calendar is, and names the same day whoever reads it. */
function dueText(dueAt: string, zone: string, calendarZone: string): string {
  if (zoned(dueAt, calendarZone).minute === 0) return dueDay(zoned(Date.parse(dueAt) - 1, calendarZone).day, zone)
  const at = zoned(dueAt, zone)
  return `${dueDay(at.day, zone)}, ${clock(at.minute)}`
}

/** `Thu 28 Jan`, with the year once it is not this one and the time when one is set: a new deadline may be months off. */
function fullDue(dueAt: string, dateOnly: boolean, zone: string): string {
  const at = zoned(dueAt, zone)
  const day = dateOnly ? dueAt.slice(0, 10) : at.day
  const year = day.slice(0, 4) === todayIn(zone, Date.now()).slice(0, 4) ? "" : ` ${day.slice(0, 4)}`
  const named = `${weekdayShort(day)} ${dayMonth(day)}${year}`
  return dateOnly ? named : `${named}, ${clock(at.minute)}`
}

/** `Deadline: Send the quote`, with the time when one is set (FR-004). */
export function deadlineHeading(deadline: DeadlineWire, zone: string): string {
  return deadline.dateOnly ? "Deadline" : `Deadline ${clock(zoned(deadline.dueAt, zone).minute)}`
}

export const deadlineDue = (deadline: DeadlineWire, zone: string): string => dueLabel(deadline.dueAt, deadline.dateOnly, zone)

/** `Wed 7 Oct, 13:30–15:30`. */
export const when = (span: { start: string; end: string }, zone: string): string => {
  const start = zoned(span.start, zone)
  const end = zoned(span.end, zone)
  return `${weekdayShort(start.day)} ${dayMonth(start.day)}, ${clockRange(start.minute, end.day === start.day ? end.minute : 24 * 60)}`
}

export interface Clock { zone: string; now: number }

/** `11:02` today, else `Fri 13 Dec, 11:02`: a run or a sync may be weeks old. */
export function whenText(instant: string, { zone, now }: Clock): string {
  const at = zoned(instant, zone)
  return at.day === todayIn(zone, now) ? clock(at.minute) : `${weekdayShort(at.day)} ${dayMonth(at.day)}, ${clock(at.minute)}`
}

/** Of a Google connection whose consent is gone. The gateway's own words for it also say where to go, which depends on the page. */
export const ACCESS_GONE = "Google access has expired or was removed."

/** The gateway's own words, closed as a sentence. */
export const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`)

export const startsAt = (instant: string, zone: string): string => {
  const at = zoned(instant, zone)
  return `${dayShort(at.day)} · ${clock(at.minute)}`
}

/** In place of a reason the gateway kept back: the scheduler's words can name anything it was shown. */
export const WITHHELD = "Private. The scheduler was shown a board you are not on."

export const CHANGE_GROUPS: { kind: BlockChangeWire["kind"]; label: string }[] = [
  { kind: "moved", label: "Moved" },
  { kind: "added", label: "Added" },
  { kind: "removed", label: "Removed" },
]

/** What a quick fix would do, and where it leaves the deadline. `ends` are those a set-aside names, where they have been read. */
export function fixLabel(fix: FixWire, zone: string, ends?: readonly (OrderEnd | null)[]): string {
  if (fix.kind === "set_aside_order") return ends ? setAsideWords(ends, fix.orderIds!.length) : "Set aside what keeps it waiting"
  if (fix.kind === "move_deadline") return `Move deadline to ${fullDue(fix.dueAt!, fix.dateOnly === true, zone)}`
  if (fix.kind === "make_hard") return "Make the deadline hard"
  if (fix.kind === "shorten_estimate") return `Shorten estimate to ${formatMinutes(fix.estimateMin!)}`
  if (fix.kind === "raise_priority") return "Raise priority"
  if (fix.busyId) return `Free “${fix.title ?? UNTITLED}”`
  return "Unpin a work block"
}

export function fixOutcome(fix: FixWire, everyDay = false): string {
  return [everyDay && EVERY_DAY, outcomeOf(fix)].filter(Boolean).join(" · ")
}

function outcomeOf(fix: FixWire): string {
  if (fix.state === "on_track") return "Fits it all"
  if (fix.shortfallMin === 0) return `Leaves it ${DEADLINE_STATE[fix.state].toLowerCase()}`
  return `Still ${formatMinutes(fix.shortfallMin)} short`
}
