import { get, patch } from "./api"
import type { BoardHueWire, SeriesRuleWire } from "./calendar-api"
import type { OrderOp, OrdersWire } from "./orders"

/* A Todo's scheduling fields (specs/013-todo-calendar/contracts/calendar-api.md, "Todo scheduling fields"). The
 * routes answer only while the calendar is enabled. */

export type EstimateKindWire = "confirmed" | "suggested" | "default"

/** One of a Todo's blocks that has not ended, as its Planned line reads it. */
export interface PlannedBlockWire {
  id: string
  start: string
  end: string
  pinned: boolean
  /** It is its Todo's fixed time. */
  fixed: boolean
  doneMin: number
}

/** The reasons a Todo has no time on the calendar; the gateway has the words, and sends them with each. */
export type NotScheduledWhy =
  | "auto_off" | "calendar_off" | "sprint_not_started" | "needs_estimate" | "no_free_time" | "beyond_horizon"
  | "no_schedule" | "no_single_slot" | "waiting_for_order" | "waiting"

/**
 * Whether and when the Todo is on the calendar (plan call C62). Null where there is nothing to say: a Todo that is closed,
 * or one whose reason is the calendar's own and the reader may not read that calendar.
 */
export type PlannedWire =
  | {
    state: "planned"
    /** The calendar owner's zone, which the times are read in. */
    timeZone: string
    /** The blocks that have not ended, soonest first. */
    blocks: PlannedBlockWire[]
    atFixedTime: boolean
    /** How many have not started, which Remove from calendar would take. */
    removable: number
    rest?: { min: number; why: string; text: string }
    /** A block put outside its preferred time's window, and why ("No room around 12:30 on Wed; placed at 15:00"). */
    preferredNote?: string
  }
  | { state: "not_scheduled"; why: NotScheduledWhy; text: string }

/** The repeating Todo that made this one, as its reader may be told of it (plan call C64). */
export interface RepeatWire {
  seriesId: string
  /** What the repeat is called, which the Todo's title bar names it by. */
  title: string
  /** The calendar the repeat is on, which opens it. */
  owner: string
  rule: SeriesRuleWire
  /** `HH:MM` in the owner's zone; null for a repeat the calendar places. */
  fixedTime: string | null
  /** `HH:MM` each Todo is aimed at, and how far it may move; never with a fixed time. */
  preferredTime?: string | null
  preferredFlexMin?: number | null
  paused: boolean
  endsOn: string | null
}

export interface TodoScheduleWire {
  todoId: string
  /** `@operator` or `user:<id>`: the calendar the Todo is on. */
  owner: string
  estimateMin: number | null
  estimateKind: EstimateKindWire | null
  progressMin: number
  remainingMin: number | null
  autoSchedule: boolean
  minChunkMin: number | null
  noChunks: boolean
  dailyCapMin: number | null
  scheduleId: string | null
  deadlineKind: "soft" | "hard"
  fixedStart: string | null
  fixedDurationMin: number | null
  /** A time of day (`HH:MM`, in the calendar's zone) the placer aims at, and how far from it a block may start: 30, 60, 120 or 1440 (any time that day). Never with a fixed time. */
  preferredTime?: string | null
  preferredFlexMin?: number | null
  /** What the placer last made of the deadline (FR-032), and why; null with no deadline or no plan. */
  deadlineState?: "on_track" | "at_risk" | "will_miss" | "missed" | null
  riskReason?: string | null
  /** Its due date is the end of its repeat's period and nobody changed it: that is no deadline anybody set. */
  dueFromRepeat?: boolean
  planned?: PlannedWire | null
  repeat?: RepeatWire | null
  /** Its board and that board's colour; absent from a gateway that does not send it. */
  board?: BoardHueWire | null
  /** What it comes after and before; absent from a gateway that does not send it. */
  orders?: OrdersWire
  /** On a write that turned Auto-schedule off: the change one Undo takes back, with the blocks that went with it. */
  changeId?: string
  version: number
}

export type SchedulePatchWire = Partial<Pick<TodoScheduleWire,
  "estimateMin" | "estimateKind" | "progressMin" | "autoSchedule" | "minChunkMin" | "noChunks" |
  "dailyCapMin" | "scheduleId" | "deadlineKind" | "fixedStart" | "fixedDurationMin" | "preferredTime" | "preferredFlexMin">> & {
  /** Take the Todo off the calendar: every block that has not started goes, pinned ones too, and Auto-schedule goes off. */
  removeFromCalendar?: true
  /** Changes to what the Todo comes after (lib/orders.ts). */
  orders?: OrderOp[]
}

export interface CalendarScheduleWire {
  id: string
  name: string
}

const scheduleRoute = (id: string) => `/api/work-items/${encodeURIComponent(id)}/schedule`

export const getTodoSchedule = (id: string) => get<TodoScheduleWire>(scheduleRoute(id))

export const patchTodoSchedule = (id: string, body: SchedulePatchWire & { expectedVersion: number }) =>
  patch<TodoScheduleWire>(scheduleRoute(id), body)

/** A calendar's named schedules. The calendar read is the one route that lists them, so it asks for a single day. */
/** The schedules of a calendar: `owner`'s, or the reader's own when none is named. */
export async function getCalendarSchedules(owner: string | undefined, day: string): Promise<CalendarScheduleWire[]> {
  const query = new URLSearchParams({ ...(owner ? { owner } : {}), from: day, to: day })
  return (await get<{ schedules?: CalendarScheduleWire[] }>(`/api/calendar?${query}`)).schedules ?? []
}

/** A Todo's next block, as its board card says it. */
export interface NextBlockWire {
  start: string
  end: string
  timeZone: string
  /** How many blocks follow it. */
  more: number
  fixed: boolean
}

export const getNextBlocks = async (ids: readonly string[]): Promise<Record<string, NextBlockWire>> =>
  (await get<{ planned: Record<string, NextBlockWire> }>(`/api/calendar/planned?ids=${ids.map(encodeURIComponent).join(",")}`)).planned
