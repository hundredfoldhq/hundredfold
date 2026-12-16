import type { ScheduleWire, WallRange, Weekday } from "@/lib/calendar-api"

/* A schedule's hours: for each weekday, the stretches work may be placed in. A day with none is a day off. */

export type Weekly = ScheduleWire["weekly"]

export const DAYS: ReadonlyArray<{ key: Weekday; short: string; name: string }> = [
  { key: "mon", short: "Mon", name: "Monday" },
  { key: "tue", short: "Tue", name: "Tuesday" },
  { key: "wed", short: "Wed", name: "Wednesday" },
  { key: "thu", short: "Thu", name: "Thursday" },
  { key: "fri", short: "Fri", name: "Friday" },
  { key: "sat", short: "Sat", name: "Saturday" },
  { key: "sun", short: "Sun", name: "Sunday" },
]

const USUAL: WallRange = ["09:00", "17:30"]

export const rangesOf = (weekly: Weekly, day: Weekday): WallRange[] => weekly[day] ?? []

/** The hours a day starts with when it is turned on: the working day nearest before it, else the nearest after. */
export function hoursLike(weekly: Weekly, day: Weekday): WallRange[] {
  const at = DAYS.findIndex((entry) => entry.key === day)
  const near = [...DAYS.slice(0, at).reverse(), ...DAYS.slice(at + 1)].find((entry) => rangesOf(weekly, entry.key).length > 0)
  return near ? rangesOf(weekly, near.key).map(([from, to]): WallRange => [from, to]) : [[...USUAL]]
}

/** A time field has no 24:00: the end of a day reads there as 00:00. */
export const endFromField = (value: string): string => (value === "00:00" ? "24:00" : value)
export const endToField = (value: string): string => (value === "24:00" ? "00:00" : value)

function dayProblem(ranges: readonly WallRange[]): string | null {
  if (ranges.some(([from, to]) => !from || !to)) return "give every time"
  if (ranges.some(([from, to]) => to <= from)) return "an end must be after its start"
  const sorted = [...ranges].sort((a, b) => a[0].localeCompare(b[0]))
  return sorted.some(([from], index) => index > 0 && from < sorted[index - 1]![1]) ? "two times overlap" : null
}

/** What is wrong with the hours, naming the day, or null. */
export function hoursProblem(weekly: Weekly): string | null {
  for (const { key, name } of DAYS) {
    const problem = dayProblem(rangesOf(weekly, key))
    if (problem) return `${name}: ${problem}`
  }
  return null
}

/** The hours as the gateway takes them: sorted, with no empty days. */
export function tidyHours(weekly: Weekly): Weekly {
  const open = DAYS.map(({ key }) => [key, [...rangesOf(weekly, key)].sort((a, b) => a[0].localeCompare(b[0]))] as const)
  return Object.fromEntries(open.filter(([, ranges]) => ranges.length > 0))
}

interface Run { first: string; last: string; hours: string }

/** `Mon–Fri 09:00–17:30`, one line for each run of days with the same hours. */
export function hoursLines(weekly: Weekly): string[] {
  const runs: Run[] = []
  let open = false
  for (const { key, short } of DAYS) {
    const hours = rangesOf(weekly, key).map(([from, to]) => `${from}–${to}`).join(", ")
    const last = runs.at(-1)
    if (!hours) open = false
    else if (open && last?.hours === hours) last.last = short
    else {
      runs.push({ first: short, last: short, hours })
      open = true
    }
  }
  return runs.map(({ first, last, hours }) => `${first === last ? first : `${first}–${last}`} ${hours}`)
}
