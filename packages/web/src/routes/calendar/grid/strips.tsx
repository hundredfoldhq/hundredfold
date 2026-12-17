import { useContext, useEffect, useRef, useState } from "react"
import { UnderStripContext } from "@/components/shell/tabs/under-strip"
import type { CalendarWire } from "@/lib/calendar-api"
import { dueOrder, isLate, type DayModel } from "../model"
import { dayLong } from "../time"
import { useEmployeeNamer } from "../use-employee-namer"
import { useSeries } from "../use-series"
import { anyTimeLabel, anyTimeOf, type AnyTimeEntry } from "./day-extras"
import { AnyTimeChip, AnyTimeFace, DueChip, DueLine } from "./strip-chips"

/* The two rows between the date and the hours (CALENDAR-LOOK.md, "What is due that day"). Each has a most it may show and
 * then a count, so the hours never start lower than that until somebody asks for more. With nothing in it a row is not
 * there, and the hours have the space. */

const DUE_ROWS = 2
const ANY_ROWS = 1

interface StripsProps {
  days: DayModel[]
  data: CalendarWire
  owner: string | undefined
  columns: string
  alone: boolean
}

interface CellProps<T> {
  day: DayModel
  items: readonly T[]
  most: number
  noun: string
  alone: boolean
  chip: (item: T) => React.ReactNode
  keyOf: (item: T) => string
}

/** One day of a row. What does not fit is a count, which opens the rest in place and goes on to the first of them. */
function Cell<T>({ day, items, most, noun, alone, chip, keyOf }: CellProps<T>) {
  const [open, setOpen] = useState(false)
  const cell = useRef<HTMLDivElement>(null)
  useEffect(() => { if (open) cell.current?.querySelectorAll<HTMLElement>("[data-chip] > button")[most]?.focus({ preventScroll: true }) }, [open, most])
  const rest = items.length - most
  const shown = open ? items : items.slice(0, most)
  const words = open ? "Show fewer" : `${rest} more`
  const count = rest > 0 && (
    <button type="button" className="cal-more" aria-expanded={open} aria-label={`${words} ${noun}, ${dayLong(day.day)}`} onClick={() => setOpen(!open)}>
      {open ? "Fewer" : alone ? words : `+${rest}`}
    </button>
  )
  return (
    <div ref={cell} className="cal-strip__c">
      {shown.map((item, index) => {
        const last = index === shown.length - 1
        return <div key={keyOf(item)} data-chip="" className="cal-strip__r">{chip(item)}{last && count}</div>
      })}
    </div>
  )
}

function Row({ label, columns, within: Box = "div", children }: { label: string; columns: string; within?: "div" | "span"; children: React.ReactNode }) {
  return (
    <Box className="cal-strip" style={{ gridTemplateColumns: columns }}>
      <span className="cal-strip__l">{label}</span>
      {children}
    </Box>
  )
}

const keyOfEntry = (entry: AnyTimeEntry) => entry.key

/** Due, then Any time, for the days shown. */
export function Strips({ days, data, owner, columns, alone }: StripsProps) {
  const series = useSeries(owner).data ?? []
  const nameOf = useEmployeeNamer()
  const any = days.map((day) => anyTimeOf(day, data, series, nameOf))
  if (!days.some((day) => day.deadlines.length > 0) && !any.some((entries) => entries.length > 0)) return null
  return (
    <div className="cal-strips" data-testid="strips">
      {days.some((day) => day.deadlines.length > 0) && (
        <Row label="Due" columns={columns}>
          {days.map((day) => (
            <Cell key={day.day} day={day} items={dueOrder(day.deadlines)} most={DUE_ROWS} noun="deadlines" alone={alone} keyOf={(deadline) => deadline.todoId} chip={(deadline) => <DueChip deadline={deadline} data={data} roomy={alone} />} />
          ))}
        </Row>
      )}
      {any.some((entries) => entries.length > 0) && (
        <Row label={anyTimeLabel(any.flat())} columns={columns}>
          {days.map((day, index) => (
            <Cell key={day.day} day={day} items={any[index]!} most={ANY_ROWS} noun="for any time" alone={alone} keyOf={keyOfEntry} chip={(entry) => <AnyTimeChip entry={entry} data={data} owner={owner} sheet={false} />} />
          ))}
        </Row>
      )}
    </div>
  )
}

const countWords = (day: DayModel, any: number): string => {
  const late = day.deadlines.filter(isLate).length
  return [day.deadlines.length > 0 && `${day.deadlines.length} due`, late > 0 && `${late} will be missed`, any > 0 && `${any} for any time`].filter(Boolean).join(", ")
}

/** On a phone both rows are one target, which opens the whole list. Under a strip of tabs Due has one row, for the height. */
export function PhoneStrips({ day, data, owner, columns, onOpen }: { day: DayModel; data: CalendarWire; owner: string | undefined; columns: string; onOpen: () => void }) {
  const any = anyTimeOf(day, data, useSeries(owner).data ?? [], useEmployeeNamer())
  const due = dueOrder(day.deadlines)
  const rows = useContext(UnderStripContext) ? 1 : DUE_ROWS
  if (due.length + any.length === 0) return null
  const more = (count: number) => (count > 0 ? <span className="cal-more">{count} more</span> : null)
  return (
    <button type="button" className="cal-strips" data-testid="strips" aria-haspopup="dialog" aria-label={`${countWords(day, any.length)} on ${dayLong(day.day)}. Show the list`} onClick={onOpen}>
      {due.length > 0 && (
        <Row label="Due" columns={columns} within="span">
          <span className="cal-strip__c">
            {due.slice(0, rows).map((deadline, index, shown) => <span key={deadline.todoId} className="cal-strip__r"><DueLine deadline={deadline} />{index === shown.length - 1 && more(due.length - rows)}</span>)}
          </span>
        </Row>
      )}
      {any.length > 0 && (
        <Row label={anyTimeLabel(any)} columns={columns} within="span">
          <span className="cal-strip__c"><span className="cal-strip__r"><AnyTimeFace entry={any[0]!} />{more(any.length - ANY_ROWS)}</span></span>
        </Row>
      )}
    </button>
  )
}
