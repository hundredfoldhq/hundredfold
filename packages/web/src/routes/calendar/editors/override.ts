import type { OverrideKind, OverrideWire, WallRange } from "@/lib/calendar-api"
import { dayShort, minuteOf } from "../time"

/* A change to one day's hours is a mask: the parts that stay open, for every schedule (FR-029a). It only ever
 * closes time, so "start later at 11:00" keeps 11:00 to midnight, which the schedule then narrows. */

export type TimedOverride = Exclude<OverrideKind, "off">

export const OVERRIDE_TITLE: Record<TimedOverride, string> = {
  start_later: "Start later",
  stop_early: "Stop early",
  block: "Block a time",
}

export const OVERRIDE_DEFAULTS: Record<TimedOverride, [string, string]> = {
  start_later: ["11:00", "24:00"],
  stop_early: ["00:00", "15:00"],
  block: ["13:00", "15:00"],
}

/** What stays open around a closed stretch. */
function around(from: string, to: string): WallRange[] | string {
  const start = minuteOf(from)
  const end = minuteOf(to)
  if (start === undefined || end === undefined || end <= start) return "The end must be after the start"
  const open: WallRange[] = []
  if (start > 0) open.push(["00:00", from])
  if (end < 24 * 60) open.push([to, "24:00"])
  return open.length > 0 ? open : "That is the whole day: choose No tasks instead"
}

/** The open ranges a choice leaves, or what is wrong with it. `from`/`to` is the closed stretch for `block`. */
export function overrideRanges(kind: TimedOverride, from: string, to: string): WallRange[] | string {
  if (kind === "block") return around(from, to)
  if (kind === "start_later") return minuteOf(from) ? [[from, "24:00"]] : "Give a time after midnight"
  return minuteOf(to) ? [["00:00", to]] : "Give a time after midnight"
}

/** What a day's override says on the grid and in its menu. */
export function overrideText(override: OverrideWire): string {
  if (override.kind === "off") return "No tasks"
  if (override.kind === "start_later") return `Start later · ${override.ranges[0]![0]}`
  if (override.kind === "stop_early") return `Stop early · ${override.ranges[0]![1]}`
  return "Time blocked"
}

export const overrideHeading = (day: string): string => `${dayShort(day)} · this day only`
