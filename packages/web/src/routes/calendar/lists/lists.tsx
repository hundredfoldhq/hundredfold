import type { CalendarWire } from "@/lib/calendar-api"
import { useSeries } from "../use-series"
import { AtRiskList } from "./at-risk-list"
import { RepeatingList } from "./repeating-list"
import { UnscheduledList } from "./unscheduled-list"

interface ListsProps {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
}

function AllLists({ data, owner, sheet }: ListsProps) {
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

/**
 * At risk, unscheduled and repeating, in that order, under the day (FR-002). `only` leaves the other two to the sidebar
 * beside the tab, which holds them: the repeating list is where repeating Todos are made and found, so every view has it.
 */
export function CalendarLists({ only, ...props }: ListsProps & { only?: "repeating" }) {
  return only === "repeating" ? <RepeatingList owner={props.owner} sheet={props.sheet} /> : <AllLists {...props} />
}
