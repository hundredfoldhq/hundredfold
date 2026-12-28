import type { SeriesKindWire, SeriesRuleWire, SeriesWire, Weekday } from "@/lib/calendar-api"
import { isAnyTime } from "@/lib/preferred-time"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { dayMonth, weekdayShort } from "../time"

/* What a repeating Todo says about itself, in words. A state is never only a colour. */

export const KIND_LABEL: Record<SeriesKindWire, string> = { must_do: "Must-do", skippable: "Skippable" }

const KIND_HINT: Record<SeriesKindWire, string> = {
  must_do: "A missed one stays open and stacks with the next",
  skippable: "A missed one is skipped when the next is due",
}
export const kindHint = (kind: SeriesKindWire): string => KIND_HINT[kind]

export const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

const WEEKDAY_NAME: Record<Weekday, string> = {
  mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun",
}

const UNIT = { daily: "day", weekly: "week", monthly: "month" } as const

const ordinal = (day: number): string => {
  const rest = day % 100
  if (rest >= 11 && rest <= 13) return `${day}th`
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`
}

/** The days a weekly rule names, in the week's order whatever order they were chosen in. */
function weeklyText(chosen: readonly Weekday[], interval: number, every: string): string {
  const days = WEEKDAYS.filter((day) => chosen.includes(day)).map((day) => WEEKDAY_NAME[day])
  if (days.length === WEEKDAYS.length) return interval === 1 ? "Every day" : `${every}, on every day`
  const named = days.length > 1 ? `${days.slice(0, -1).join(", ")} and ${days[days.length - 1]}` : days[0]
  return interval === 1 ? `Every ${named}` : `${every} on ${named}`
}

/** "Every Mon, Wed and Fri", "Every day", "Every 2 weeks", "Every month on the 1st". */
export function ruleText({ freq, interval, days, monthDay }: SeriesRuleWire): string {
  const every = interval === 1 ? `Every ${UNIT[freq]}` : `Every ${interval} ${UNIT[freq]}s`
  if (freq === "weekly" && days?.length) return weeklyText(days, interval, every)
  return freq === "monthly" && monthDay ? `${every} on the ${ordinal(monthDay)}` : every
}

/** The line under a series' title: how often, when, how long, and what becomes of a missed one. */
export function seriesDetail(series: SeriesWire): string {
  const estimate = series.template.estimateMin ? formatMinutes(series.template.estimateMin) : ""
  return [ruleText(series.rule), series.fixedTime ? `at ${series.fixedTime}` : series.template.preferredTime && (isAnyTime(series.template.preferredFlexMin) ? "any time that day" : `around ${series.template.preferredTime}`), estimate, series.paused && "Paused", series.endsOn && `until ${dayMonth(series.endsOn)}`]
    .filter(Boolean).join(" · ")
}

/** "×2 overdue" for a stack of two or more; one overdue occurrence is "Overdue". */
export function stackText(overdue: number): string {
  if (overdue >= 2) return `×${overdue} overdue`
  return overdue === 1 ? "Overdue" : ""
}

/** What a series is called; one on a board its owner lost has no title to show. */
export const seriesTitle = (series: SeriesWire): string => (series.private ? "Private repeating Todo" : series.template.title)

const PROBLEM: Record<NonNullable<SeriesWire["problem"]>["code"], string> = {
  parent_closed: "Paused: its parent Todo is closed, so it makes nothing",
  parent_unreadable: "Paused: its parent Todo can no longer be read, so it makes nothing",
  parent_too_deep: "Paused: its parent Todo is now too deep to take sub-Todos, so it makes nothing",
  board_unreadable: "Its board is no longer readable, so it makes nothing",
  board_read_only: "You can no longer add to its board, so it makes nothing",
  board_archived: "Its board is archived, so it makes nothing",
  assignee_refused: "Whoever its Todos go to can no longer take them, so it makes nothing",
  project_archived: "Its project is archived, so its Todos are in no project",
  project_unavailable: "Its project is not on this board, so its Todos are in no project",
}

const stackFull = ({ atRisk }: SeriesWire): string => (atRisk ? `Stack full (${atRisk.open} of ${atRisk.limit}): ${atRisk.waiting} waiting` : "")

/** What is wrong with a series, if anything: a board or an assignee that takes none of its Todos, or a full stack. */
export function seriesWarning(series: SeriesWire): string {
  const code = series.problem?.code
  if (!code) return stackFull(series)
  // A project's problem stops nothing, so a full stack is still to be said, and first.
  return [code.startsWith("project_") ? stackFull(series) : "", PROBLEM[code]].filter(Boolean).join(". ")
}

export const weekdayName = (day: string): string => weekdayShort(day)
