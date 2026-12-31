import { useState } from "react"
import { ChevronRight } from "@/components/ui/icon"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import type { CalendarWire } from "@/lib/calendar-api"
import { boardLooks, boardProps } from "../board"
import { useSeries } from "../use-series"
import { AtRiskList } from "./at-risk-list"
import { riskRows } from "./risk-rows"
import { NAMES } from "./list-names"
import { RepeatingList } from "./repeating-list"
import { UnscheduledList } from "./unscheduled-list"

/* At risk, Unscheduled and Repeating: quiet rows at the foot of the sidebar, a row above a phone's tab bar, and a panel
 * beside the grid in the tab. One description of the three feeds them all. */

interface ListsProps {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
}

interface ListInfo {
  id: "risk" | "unscheduled" | "repeating"
  title: string
  /** Undefined while it is not known, so that a row never claims a number it does not have. */
  count?: number
  warn?: boolean
  /** What can be done with the rows. */
  hint?: string
  /** What an empty one says when somebody opens it. */
  none: string
  body: React.ReactNode
}

function useLists({ data, owner, sheet }: ListsProps): ListInfo[] {
  const series = useSeries(owner).data
  // A must-do series with no room for what it owes is at risk as a whole (FR-044), not any one of its Todos.
  const stacked = (series ?? []).filter((one) => one.atRisk !== null)
  const risk = riskRows(data.atRisk).length + stacked.length
  return [
    { id: "risk", title: NAMES.risk, count: risk, warn: risk > 0, none: "Nothing is at risk.", body: <AtRiskList data={data} series={stacked} owner={owner} sheet={sheet} /> },
    {
      id: "unscheduled", title: NAMES.unscheduled, count: data.unscheduled.length, hint: sheet ? undefined : "drag one onto the grid", none: "Everything that can be planned is.",
      body: <UnscheduledList items={data.unscheduled} data={data} owner={owner} sheet={sheet} />,
    },
    { id: "repeating", title: NAMES.repeating, count: series?.length, none: "", body: <RepeatingList data={data} owner={owner} sheet={sheet} /> },
  ]
}

const isEmpty = ({ id, count }: ListInfo): boolean => id !== "repeating" && count === 0
/** An empty one says so. Its list stays, as it may hold an editor whose row has just gone. */
const bodyOf = (list: ListInfo): React.ReactNode => <>{isEmpty(list) && <p className="cal-said2">{list.none}</p>}{list.body}</>
const flag = (on: boolean | undefined) => (on ? "" : undefined)

/** The sidebar's: a row each with its count, which opens in place. `first` goes over them. */
export function ListRows({ first, ...props }: ListsProps & { first?: React.ReactNode }) {
  const [open, setOpen] = useState<readonly string[]>([])
  const toggle = (id: string) => setOpen(open.includes(id) ? open.filter((other) => other !== id) : [...open, id])
  return (
    <div className="cal-rows" data-testid="calendar-lists">
      {first}
      {useLists(props).map((list) => (
        <section key={list.id} aria-label={list.title}>
          <button type="button" className="cal-row" aria-expanded={open.includes(list.id)} data-warn={flag(list.warn)} onClick={() => toggle(list.id)}>
            <ChevronRight size={12} aria-hidden /><span>{list.title}</span><span className="cal-grow" />{Boolean(list.count) && <b>{list.count}</b>}
          </button>
          {open.includes(list.id) && <div className="cal-rows__in">{bodyOf(list)}</div>}
        </section>
      ))}
    </div>
  )
}

/** A phone's: one row over its tab bar, each opening its list in a sheet. */
export function ListBar(props: ListsProps) {
  const [open, setOpen] = useState<string | null>(null)
  const lists = useLists(props)
  const shown = lists.find((list) => list.id === open)
  return (
    <div className="cal-ph__lists" data-testid="calendar-lists">
      {lists.map((list) => <button key={list.id} type="button" aria-haspopup="dialog" data-warn={flag(list.warn)} onClick={() => setOpen(list.id)}>{list.title} {Boolean(list.count) && <b>{list.count}</b>}</button>)}
      <Dialog open={shown !== undefined} onOpenChange={(next) => { if (!next) setOpen(null) }}>
        <DialogContent placement="sheet-bottom" showCloseButton={false} className="cal">
          <DialogTitle className="text-[16px]">{shown?.title}</DialogTitle>
          {shown && bodyOf(shown)}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** Which colour is which board. */
function Key({ data }: { data: CalendarWire }) {
  const boards = boardLooks(data)
  if (boards.length === 0) return null
  return (
    <section>
      <h2>Boards</h2>
      <ul className="cal-key" data-testid="board-key">{boards.map((board) => <li key={board.name} title={board.name}><b className="cal-sw" {...boardProps(board)} aria-hidden /><span>{board.name}</span></li>)}</ul>
    </section>
  )
}

/** The tab's: a panel beside the grid, with the key to the colours under it. A list with nothing in it is not there. */
export function ListPanel(props: ListsProps) {
  return (
    <aside className="cal-lists" aria-label="Lists" data-testid="calendar-lists">
      {useLists(props).map((list) => (
        <section key={list.id} aria-label={list.title} hidden={isEmpty(list)}>
          <h2>{list.title}{list.hint && <em>{list.hint}</em>}</h2>
          {list.body}
        </section>
      ))}
      <Key data={props.data} />
    </aside>
  )
}
