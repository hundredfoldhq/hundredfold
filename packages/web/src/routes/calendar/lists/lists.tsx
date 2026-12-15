import type { CalendarWire } from "@/lib/calendar-api"
import { AtRiskList } from "./at-risk-list"
import { RepeatingList } from "./repeating-list"
import { UnscheduledList } from "./unscheduled-list"

/** At risk, unscheduled and repeating, in that order, under the day (FR-002). */
export function CalendarLists({ data, owner, sheet }: {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
}) {
  return (
    <>
      <AtRiskList items={data.atRisk} calendarZone={data.timeZone} sheet={sheet} />
      <UnscheduledList items={data.unscheduled} owner={owner} sheet={sheet} />
      <RepeatingList owner={owner} sheet={sheet} />
    </>
  )
}
