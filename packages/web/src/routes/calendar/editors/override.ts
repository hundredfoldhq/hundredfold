import type { OverrideWire } from "@/lib/calendar-api"
import { dayShort } from "../time"

/* A day's hours can still be changed, and what an earlier release wrote of them is still read: a mask of the parts that
 * stay open, for every schedule (FR-029a). The app writes one only for "No tasks" now. A stretch of the day taken out is a
 * Block time, which is its own kind of blocked time. */

/** What a day's override says on the grid, in a list of changes and in its menu. */
export function overrideText(override: OverrideWire): string {
  if (override.kind === "off") return "No tasks"
  if (override.kind === "start_later") return `Opens at ${override.ranges[0]![0]}`
  if (override.kind === "stop_early") return `Closes at ${override.ranges[0]![1]}`
  return "Time blocked"
}

export const overrideHeading = (day: string): string => `${dayShort(day)} · this day only`
