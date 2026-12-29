import { ChevronRight } from "@/components/ui/icon"

export const NAMES = { risk: "At risk", unscheduled: "Unscheduled", repeating: "Repeating" } as const

/** The rows at the foot of the sidebar before the calendar has been read: their names, and no counts. */
export const ListRowsFrame = () => (
  <div className="cal-rows">
    {Object.values(NAMES).map((title) => <div key={title} className="cal-row"><ChevronRight size={12} aria-hidden /><span>{title}</span></div>)}
  </div>
)
