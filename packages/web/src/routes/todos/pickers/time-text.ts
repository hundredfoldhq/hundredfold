import { pad2, parseClock } from "@/lib/schedule-time"

/* A time of day as the drawn time field takes it: typed in any of the ways people write one, or chosen from the quarter
 * hours. Minutes are on steps of five, as the calendar's are, and an end may be 24:00. */

const STEP = 5
const QUARTER = 15
const DAY = 24 * 60

export const clockText = (minute: number): string => `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`

/** `HH:MM` as minutes, 24:00 included; undefined for anything else. */
export function minutesOf(value: string): number | undefined {
  const match = /^(\d{2}):([0-5]\d)$/.exec(value)
  const minute = match ? Number(match[1]) * 60 + Number(match[2]) : DAY + 1
  return minute <= DAY ? minute : undefined
}

/** What somebody typed as `HH:MM`, to the nearest five minutes; null when it is not a time. `end` also takes 24:00. */
export function readTime(text: string, end: boolean): string | null {
  if (/^\s*24(?:[:.]?00)?\s*$/.test(text)) return end ? "24:00" : null
  const typed = parseClock(text)
  if (!typed) return null
  const minute = Math.round((typed.hour * 60 + typed.minute) / STEP) * STEP
  return minute === DAY ? (end ? "24:00" : "23:55") : clockText(minute)
}

export interface TimeChoice { value: string; length?: string }

const lengthText = (minutes: number): string =>
  [minutes >= 60 && `${Math.floor(minutes / 60)}h`, minutes % 60 > 0 && `${minutes % 60}m`].filter(Boolean).join(" ")

/** The quarter hours to choose from. After a start they begin a quarter hour on, and each says how long that makes it. */
export function timeChoices(after: string | undefined, end: boolean): TimeChoice[] {
  const start = after === undefined ? undefined : minutesOf(after)
  const last = end ? DAY : DAY - QUARTER
  const from = start === undefined ? 0 : Math.min(start + QUARTER, last)
  const choices: TimeChoice[] = []
  for (let minute = from; minute <= last; minute += QUARTER) {
    choices.push({ value: clockText(minute), ...(start === undefined ? {} : { length: lengthText(minute - start) }) })
  }
  return choices
}

/** The choice nearest at or before a time, where the list opens. */
export function nearestChoice(choices: readonly TimeChoice[], value: string): number {
  const after = choices.findIndex((choice) => choice.value > value)
  return Math.max(0, (after === -1 ? choices.length : after) - 1)
}
