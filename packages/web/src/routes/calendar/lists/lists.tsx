import type { CalendarWire } from "@/lib/calendar-api"
import { useSeries } from "../use-series"
import { AtRiskList } from "./at-risk-list"
import { RepeatingList } from "./repeating-list"
import { UnscheduledList } from "./unscheduled-list"

/** At risk, unscheduled and repeating, in that order, under the day (FR-002). */
export function CalendarLists({ data, owner, sheet }: {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
}) {
  // A must-do series with no room for what it owes is at risk as a whole (FR-044), not any one of its Todos.
  const stacked = (useSeries(owner).data ?? []).filter((series) => series.atRisk !== null)
  return (
    <>
      <AtRiskList items={data.atRisk} series={stacked} owner={owner} calendarZone={data.timeZone} sheet={sheet} />
      <UnscheduledList items={data.unscheduled} owner={owner} sheet={sheet} />
      <RepeatingList owner={owner} sheet={sheet} />
    </>
  )
}
