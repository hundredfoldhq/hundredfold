import type { CalendarScheduleWire, SchedulePatchWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { formatMinutes } from "./duration"

/* What each scheduling field of the Todo rail reads as, and what may be chosen for it (todo.html, the Schedule
 * group). Fixed time is edited apart: it is a date, a time and a length together. */

export interface ScheduleChoice {
  key: string
  label: string
  sub?: string
  checked?: boolean
  patch: SchedulePatchWire
}

export interface ScheduleField {
  key: string
  label: string
  /** Shown, and not to be changed from here. */
  readOnly?: boolean
  value: string
  /** Where an estimate came from, when nobody has confirmed it. */
  mark?: string
  choices: ScheduleChoice[]
  /** A duration typed by hand, and the smallest the gateway takes. */
  custom?: { min: number; patch(minutes: number): SchedulePatchWire }
}

const sizes = (minutes: readonly number[], current: number | null, patch: (value: number) => SchedulePatchWire): ScheduleChoice[] =>
  minutes.map((value) => ({ key: String(value), label: formatMinutes(value), checked: current === value, patch: patch(value) }))

/** Picking an estimate confirms it, even when it repeats the guess. */
const confirmed = (estimateMin: number): SchedulePatchWire => ({ estimateMin, estimateKind: "confirmed" })

const UNCONFIRMED_MARK = { suggested: "Suggested", default: "Default", confirmed: undefined } as const

function estimateField({ estimateMin, estimateKind }: TodoScheduleWire): ScheduleField {
  const mark = estimateKind ? UNCONFIRMED_MARK[estimateKind] : undefined
  const choices = sizes([15, 30, 60, 120, 240, 480], estimateMin, confirmed)
  if (mark) choices.unshift({ key: "confirm", label: `Confirm ${formatMinutes(estimateMin!)}`, patch: { estimateKind: "confirmed" } })
  if (estimateMin !== null) choices.push({ key: "clear", label: "Clear estimate", patch: { estimateMin: null } })
  const value = estimateMin === null ? "Not set" : `${mark ? "~" : ""}${formatMinutes(estimateMin)}`
  return { key: "estimate", label: "Estimate", value, mark, choices, custom: { min: 1, patch: confirmed } }
}

function progressValue({ estimateMin, progressMin }: TodoScheduleWire): string {
  if (progressMin === 0) return "Not started"
  return estimateMin === null ? `${formatMinutes(progressMin)} done` : `${formatMinutes(progressMin)} of ${formatMinutes(estimateMin)}`
}

function progressField(view: TodoScheduleWire): ScheduleField {
  const { estimateMin, progressMin } = view
  const done = (value: number): SchedulePatchWire => ({ progressMin: value })
  const choices: ScheduleChoice[] = [{ key: "none", label: "Not started", checked: progressMin === 0, patch: done(0) }]
  if (estimateMin !== null) choices.push({ key: "all", label: "All of it", checked: progressMin === estimateMin, patch: done(estimateMin) })
  return { key: "progress", label: "Progress", value: progressValue(view), choices, custom: { min: 0, patch: done } }
}

function chunkField({ minChunkMin, noChunks }: TodoScheduleWire): ScheduleField {
  const size = (value: number | null): SchedulePatchWire => ({ minChunkMin: value, noChunks: false })
  const chosen = noChunks ? null : minChunkMin
  const value = noChunks ? "Don't split" : minChunkMin === null ? "Default" : formatMinutes(minChunkMin)
  return {
    key: "chunk",
    label: "Min chunk",
    value,
    choices: [
      { key: "default", label: "Calendar default", checked: !noChunks && minChunkMin === null, patch: size(null) },
      ...sizes([30, 60, 120], chosen, size),
      { key: "whole", label: "Don't split it", checked: noChunks, patch: { noChunks: true } },
    ],
    custom: { min: 5, patch: size },
  }
}

function capField({ dailyCapMin }: TodoScheduleWire): ScheduleField {
  const cap = (value: number | null): SchedulePatchWire => ({ dailyCapMin: value })
  return {
    key: "cap",
    label: "Daily cap",
    value: dailyCapMin === null ? "No cap" : `${formatMinutes(dailyCapMin)} a day`,
    choices: [{ key: "none", label: "No cap", checked: dailyCapMin === null, patch: cap(null) }, ...sizes([60, 120, 240], dailyCapMin, cap)],
    custom: { min: 1, patch: cap },
  }
}

/** `schedules` is undefined where they cannot be read (another person's calendar), and then nothing may be chosen. */
function namedScheduleField({ scheduleId }: TodoScheduleWire, readable: CalendarScheduleWire[] | undefined): ScheduleField {
  const schedules = readable ?? []
  // A schedule that is set but not named here is still set: calling it "Default" would be wrong.
  const set = scheduleId === null ? "Default" : "Named schedule"
  return {
    key: "schedule",
    label: "Schedule",
    readOnly: readable === undefined,
    value: schedules.find((schedule) => schedule.id === scheduleId)?.name ?? set,
    choices: [
      { key: "default", label: "Calendar default", checked: scheduleId === null, patch: { scheduleId: null } },
      ...schedules.map((schedule) => ({ key: schedule.id, label: schedule.name, checked: schedule.id === scheduleId, patch: { scheduleId: schedule.id } })),
    ],
  }
}

function deadlineField({ deadlineKind }: TodoScheduleWire): ScheduleField {
  const kind = (value: "soft" | "hard", label: string, sub: string): ScheduleChoice =>
    ({ key: value, label, sub, checked: deadlineKind === value, patch: { deadlineKind: value } })
  return {
    key: "deadline",
    // Its state, under "Deadline", is a row of its own (deadline-rail.tsx).
    label: "Deadline type",
    value: deadlineKind === "hard" ? "Hard" : "Soft",
    choices: [
      kind("soft", "Soft", "Work stays inside the schedule"),
      kind("hard", "Hard", "Work may go outside the schedule to meet it"),
    ],
  }
}

/**
 * The fields in the order the rail lists them. A deadline's kind means nothing without a due date, nor when the due date
 * is only the end of a repeat's period, which nobody set as a deadline: until a person changes it there is no "Soft".
 */
export function scheduleFields(view: TodoScheduleWire, schedules: CalendarScheduleWire[] | undefined, hasDueDate: boolean): ScheduleField[] {
  return [
    estimateField(view),
    progressField(view),
    chunkField(view),
    capField(view),
    namedScheduleField(view, schedules),
    ...(hasDueDate && !view.dueFromRepeat ? [deadlineField(view)] : []),
  ]
}
