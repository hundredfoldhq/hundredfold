import type { CalendarWire } from "@/lib/calendar-api"
import { AtRiskList } from "./at-risk-list"
import { RepeatingList, type RepeatingItem } from "./repeating-list"
import { UnscheduledList } from "./unscheduled-list"

/** At risk, unscheduled and repeating, in that order, under the day (FR-002). */
export function CalendarLists({ data, owner, sheet, repeating = [] }: {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
  repeating?: RepeatingItem[]
}) {
  return (
    <>
      <AtRiskList items={data.atRisk} calendarZone={data.timeZone} sheet={sheet} />
      <UnscheduledList items={data.unscheduled} owner={owner} sheet={sheet} />
      <RepeatingList items={repeating} />
    </>
  )
}
