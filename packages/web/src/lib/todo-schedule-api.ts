import { get, patch } from "./api"

/* A Todo's scheduling fields (specs/013-todo-calendar/contracts/calendar-api.md, "Todo scheduling fields"). The
 * routes answer only while the calendar is enabled. */

export type EstimateKindWire = "confirmed" | "suggested" | "default"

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
  /** What the placer last made of the deadline (FR-032), and why; null with no deadline or no plan. */
  deadlineState?: "on_track" | "at_risk" | "will_miss" | "missed" | null
  riskReason?: string | null
  /** Its due date is the end of its repeat's period and nobody changed it: that is no deadline anybody set. */
  dueFromRepeat?: boolean
  version: number
}

export type SchedulePatchWire = Partial<Pick<TodoScheduleWire,
  "estimateMin" | "estimateKind" | "progressMin" | "autoSchedule" | "minChunkMin" | "noChunks" |
  "dailyCapMin" | "scheduleId" | "deadlineKind" | "fixedStart" | "fixedDurationMin">>

export interface CalendarScheduleWire {
  id: string
  name: string
}

const scheduleRoute = (id: string) => `/api/work-items/${encodeURIComponent(id)}/schedule`

export const getTodoSchedule = (id: string) => get<TodoScheduleWire>(scheduleRoute(id))

export const patchTodoSchedule = (id: string, body: SchedulePatchWire & { expectedVersion: number }) =>
  patch<TodoScheduleWire>(scheduleRoute(id), body)

/** A calendar's named schedules. The calendar read is the one route that lists them, so it asks for a single day. */
export async function getCalendarSchedules(owner: string, day: string): Promise<CalendarScheduleWire[]> {
  const query = new URLSearchParams({ owner, from: day, to: day })
  return (await get<{ schedules?: CalendarScheduleWire[] }>(`/api/calendar?${query}`)).schedules ?? []
}
