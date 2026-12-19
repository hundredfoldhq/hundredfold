import { useRef } from "react"
import { useNavigate } from "react-router-dom"
import type { CalendarWire, DeadlineWire } from "@/lib/calendar-api"
import { ChevronRight, Flag, Repeat, TriangleAlert } from "@/components/ui/icon"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { boardLook } from "../board"
import { DayOff } from "../grid/day-header"
import { anyTimeLabel, type AnyTimeEntry } from "../grid/day-extras"
import type { ItemContext } from "../grid/item-card"
import { useOpenRepeat } from "../grid/preview-card"
import { AnyTimeChip, dueTime } from "../grid/strip-chips"
import { DEADLINE_STATE, DAYS_OFF, NO_TASKS } from "../labels"
import { PlaceControl, type Placeable } from "../lists/unscheduled-list"
import { deadlineDay, isDayOff, isLate, isDone } from "../model"
import { seriesTitle, stackText } from "../series/series-text"
import { dayFull, dayMonth, dayNumber, monthLong, weekdayLong, weekdayShort, zoned, clock } from "../time"
import type { useDrop } from "../grid/use-drop"
import { agenda, type AgendaRow } from "./agenda"
import { Row } from "./agenda-list"
import type { AgendaDay, AgendaQuiet, OverdueRow } from "./plan"

/* The Agenda's lines (CALENDAR-LOOK.md): a day's name and what is on it, what is overdue, and the lines that fold what has gone or what
 * happens every day. A row opens what it stands for, as it does in the other views. */

export interface AgendaContext extends ItemContext {
  zone: string
  now: number
  today: string
  nameOf: (employee: string) => string
  drop: ReturnType<typeof useDrop>["drop"]
  /** The day's name opens that day in Day. */
  onOpenDay: (day: string) => void
  /** Which lines are open. */
  open: ReadonlySet<string>
  toggle: (key: string) => void
}

/* ── Words ──────────────────────────────────────────────────────────────────── */

/** When a Todo is next planned, as the Overdue section says it: "today 16:15", "Thu 16:15", or with its date once it is further off. */
export function plannedText(at: string, zone: string, today: string): string {
  const { day, minute } = zoned(at, zone)
  const near = Date.parse(day) - Date.parse(today)
  const when = day === today ? "today" : near === 86_400_000 ? "tomorrow" : near > 0 && near < 7 * 86_400_000 ? weekdayShort(day) : dayMonth(day)
  return `Planned ${when} ${clock(minute)}`
}

/** `Today`, `Tomorrow`, or the day's name. */
export function dayName(day: string, today: string): string {
  if (day === today) return "Today"
  return Date.parse(day) - Date.parse(today) === 86_400_000 ? "Tomorrow" : weekdayLong(day)
}

const duration = (minutes: number): string => formatMinutes(Math.max(1, minutes))

/** How long a thing in the day's list takes, or on the one going on how long is left. */
export const lengthOf = (row: Extract<AgendaRow, { kind: "item" }>): string =>
  (row.now === undefined ? duration(row.item.end - row.item.start) : `${duration(row.item.end - row.now)} left`)

/* ── Place ──────────────────────────────────────────────────────────────────── */

/** What Place offers the Todo: the Unscheduled list's own offer where it holds it, and the usual length where it does not. */
function placeable(data: Pick<CalendarWire, "unscheduled">, todoId: string, title: string): Placeable {
  const item = data.unscheduled.find((one) => one.todoId === todoId)
  return item ?? { todoId, title }
}

/* ── A Todo's row ───────────────────────────────────────────────────────────── */

interface TodoRowProps { deadline: DeadlineWire; context: AgendaContext; overdue?: boolean }

/** What a deadline's row says under its title: the board, and when it is planned or who has it, or that it has no time. */
function todoSaid(deadline: DeadlineWire, context: AgendaContext, overdue: boolean): { said: string; place: boolean } {
  const board = boardLook(context.data, deadline.board).name
  const late = !overdue && isLate(deadline) ? DEADLINE_STATE[deadline.state!] : undefined
  if (deadline.nextBlock && overdue) return { said: [board, plannedText(deadline.nextBlock, context.zone, context.today)].filter(Boolean).join(" · "), place: false }
  if (deadline.nextBlock) return { said: [board, late].filter(Boolean).join(" · "), place: false }
  // An employee who has it needs none of the person's time, so there is no Place for it.
  if (deadline.employee) return { said: [board, late, `With ${context.nameOf(deadline.employee)}`].filter(Boolean).join(" · "), place: false }
  return { said: [board, late, overdue ? undefined : "No time planned"].filter(Boolean).join(" · "), place: true }
}

/** The words of a deadline's row for a reader who cannot see it. */
const todoLabel = (deadline: DeadlineWire, said: string, by: string | undefined, overdue: boolean): string =>
  [`${overdue ? "Overdue" : "Due"}: ${deadline.title}`, said, by, deadline.todoId].filter(Boolean).join(", ")

/** What the first column of a deadline's row says: when it was due, or that it is. */
const todoWhen = (deadline: DeadlineWire, zone: string, overdue: boolean, today: string): string => (overdue ? lateDay(deadlineDay(deadline, zone), today) : "Due")

/** The day something fell due, with its year when that is not this year, so a Todo more than a year late is not read as a recent one. */
const lateDay = (day: string, today: string): string => (day.slice(0, 4) === today.slice(0, 4) ? dayMonth(day) : `${dayMonth(day)} ${day.slice(0, 4)}`)

/** "by 17:00" for a deadline with a time, which Overdue does not say. */
const todoBy = (deadline: DeadlineWire, zone: string, overdue: boolean): string | undefined =>
  (overdue || deadline.dateOnly ? undefined : `by ${dueTime(deadline, zone)}`)

/** A Todo with a deadline, in Overdue or under Due. It opens the Todo; Place, where it has no time, is beside it and not in it. */
function TodoRow({ deadline, context, overdue = false }: TodoRowProps) {
  const navigate = useNavigate()
  const { said, place } = todoSaid(deadline, context, overdue)
  const late = overdue || isLate(deadline)
  const Mark = late ? TriangleAlert : Flag
  const by = todoBy(deadline, context.zone, overdue)
  return (
    <li className="cal-ag__r" data-testid={overdue ? "overdue-row" : "due-row"}>
      <button type="button" aria-label={todoLabel(deadline, said, by, overdue)} data-late={late ? "" : undefined} className="cal-pl__r" onClick={() => void navigate(`/todos/${encodeURIComponent(deadline.todoId)}`)}>
        <i>{todoWhen(deadline, context.zone, overdue, context.today)}</i>
        <Mark size={14} aria-hidden className="cal-ag__m" />
        <span><span className="block">{deadline.title}</span>{said && <small>{said}</small>}</span>
        {by && <em className="cal-pl__e">{by}</em>}
      </button>
      {place && <PlaceControl item={placeable(context.data, deadline.todoId, deadline.title)} sheet={context.sheet} drop={context.drop} pill />}
    </li>
  )
}

/** A must-do repeat with Todos overdue: one row for them all. It opens the repeat. */
function RepeatRow({ row, context }: { row: Extract<OverdueRow, { kind: "repeat" }>; context: AgendaContext }) {
  const button = useRef<HTMLButtonElement>(null)
  const { open, disabled } = useOpenRepeat(context.owner, context.sheet, row.series.id, button)
  const { data, now, zone, today } = context
  const title = seriesTitle(row.series)
  // The repeat's own Todo has no row in `overdue` to carry `nextBlock` (a period end nobody set is left out of it), so when it is planned is read from
  // the blocks loaded; and whether it needs a time at all from the server: `unscheduled` leaves out a Todo that holds a block anywhere, on any page
  // or on the other calendar, so Place is offered only for a Todo the server says has none.
  const next = data.blocks.filter((block) => block.todoId === row.head.todoId && Date.parse(block.end) > now && !isDone(block)).map((block) => block.start).sort()[0]
  const holder = row.series.template.assignee
  const place = next === undefined && !holder && data.unscheduled.some((one) => one.todoId === row.head.todoId)
  const board = boardLook(data, row.series.board).name
  const kind = [board, "Repeating"].filter(Boolean).join(" · ")
  const later = next ? plannedText(next, zone, today) : holder ? `With ${context.nameOf(holder)}` : ""
  const said = [[kind, stackText(row.count)].filter(Boolean).join(", "), later].filter(Boolean).join(" · ")
  return (
    <li className="cal-ag__r" data-testid="overdue-row">
      <button ref={button} type="button" disabled={disabled} aria-label={`Overdue: ${title}, ${said}`} data-late="" className="cal-pl__r" onClick={open}>
        <i>{lateDay(row.head.periodStart, today)}</i>
        <TriangleAlert size={14} aria-hidden className="cal-ag__m" />
        <span><span className="block">{title}</span><small>{said}</small></span>
      </button>
      {place && <PlaceControl item={placeable(data, row.head.todoId, title)} sheet={context.sheet} drop={context.drop} pill />}
    </li>
  )
}

/* ── Overdue ────────────────────────────────────────────────────────────────── */

/** Rows of Overdue shown before the rest are counted. */
export const OVERDUE_ROWS = 5

/** The day a row of Overdue fell due. */
const dayDue = (row: OverdueRow, zone: string): string => (row.kind === "repeat" ? row.head.periodStart : deadlineDay(row.deadline, zone))

export function OverdueSection({ rows, context }: { rows: readonly OverdueRow[]; context: AgendaContext }) {
  const open = context.open.has("overdue")
  const shown = open ? rows : rows.slice(0, OVERDUE_ROWS)
  const more = rows.length - shown.length
  // A date with a year is wider than one without ("30 Sept 2025" is about 86px at 13px): the time column is wider for every row of the section, so its titles still line up.
  const yeared = rows.some((row) => dayDue(row, context.zone).slice(0, 4) !== context.today.slice(0, 4))
  return (
    <section aria-label="Overdue" className="cal-ag__day cal-ag__over" data-late="" data-testid="agenda-overdue" style={yeared ? ({ "--ag-time": "92px" } as React.CSSProperties) : undefined}>
      <h2 className="cal-ag__h">
        <span className="cal-ag__ov"><TriangleAlert size={16} aria-hidden /><span>Overdue<small>{rows.length} {rows.length === 1 ? "Todo" : "Todos"}</small></span></span>
      </h2>
      <ul className="cal-ag__rows">
        {shown.map((row) => (row.kind === "repeat" ? <RepeatRow key={row.key} row={row} context={context} /> : <TodoRow key={row.key} deadline={row.deadline} context={context} overdue />))}
        {(more > 0 || open && rows.length > OVERDUE_ROWS) && (
          <li>
            <button type="button" className="cal-ag__fold" aria-expanded={open} onClick={() => context.toggle("overdue")}>
              <ChevronRight size={14} aria-hidden />{open ? "Show fewer" : `${more} more`}
            </button>
          </li>
        )}
      </ul>
    </section>
  )
}

/* ── A day ──────────────────────────────────────────────────────────────────── */

/** A line that folds what is in it, and opens it in place. */
function Fold({ id, open, context, children, icon, rows }: { id: string; open: boolean; context: AgendaContext; children: React.ReactNode; icon?: React.ReactNode; rows: React.ReactNode }) {
  return (
    <>
      <li>
        <button type="button" className="cal-ag__fold" aria-expanded={open} onClick={() => context.toggle(id)}>
          {icon ?? <ChevronRight size={14} aria-hidden />}{children}
        </button>
      </li>
      {open && rows}
    </>
  )
}

function AnyRow({ entry, context, label }: { entry: AnyTimeEntry; context: AgendaContext; label: string }) {
  return <li><AnyTimeChip entry={entry} data={context.data} owner={context.owner} sheet={context.sheet} row column={label} /></li>
}

const rowsOf = (items: AgendaDay["items"], now: number | null) => agenda({ items }, now)

/** What an item's card is given: the rest of the context is the list's own. */
const cardContext = ({ data, owner, sheet, focusable }: AgendaContext): ItemContext => ({ data, owner, sheet, focusable })

function DayHead({ entry, context }: { entry: AgendaDay; context: AgendaContext }) {
  const { day, model } = entry
  const { today } = context
  const name = dayName(day, today)
  // Beside its number the name needs the weekday or the month; with no number (a phone) the whole date.
  const near = day === today || name === "Tomorrow"
  const date = near ? `${weekdayShort(day)} ${dayNumber(day)} ${monthLong(day)}` : `${dayNumber(day)} ${monthLong(day)}`
  return (
    <h2 className="cal-ag__h">
      <button type="button" className="cal-ag__n" aria-label={`${dayFull(day)}${day === today ? ", today" : ""}. Open the day`} onClick={() => context.onOpenDay(day)}>
        <b>{dayNumber(day)}</b>
        <span>{name}<small><span className="cal-ag__w">{near ? weekdayLong(day) : monthLong(day)}</span><span className="cal-ag__p">{date}</span></small></span>
      </button>
      {isDayOff(model) && <DayOff timeOff={model.timeOff} calendarZone={context.data.timeZone} owner={context.owner} sheet={context.sheet} />}
    </h2>
  )
}

export function DaySection({ entry, context }: { entry: AgendaDay; context: AgendaContext }) {
  const { day, events, due, any, items, earlier, everyday } = entry
  const isOpen = (id: string) => context.open.has(id)
  const nowMinute = day === context.today ? zoned(context.now, context.zone).minute : null
  const timed = rowsOf(items, nowMinute)
  return (
    <section aria-label={dayFull(day)} className="cal-ag__day" data-today={day === context.today ? "" : undefined} data-testid={`agenda-day-${day}`}>
      <DayHead entry={entry} context={context} />
      <ul className="cal-ag__rows">
        {events.map((one) => <AnyRow key={one.key} entry={one} context={context} label={anyTimeLabel([one])} />)}
        {due.map((deadline) => <TodoRow key={deadline.todoId} deadline={deadline} context={context} />)}
        {any.map((one) => <AnyRow key={one.key} entry={one} context={context} label={anyTimeLabel([one])} />)}
        {earlier && (
          <Fold id={`earlier-${day}`} open={isOpen(`earlier-${day}`)} context={context} rows={rowsOf(earlier.items, null).map((row) => <Row key={row.key} {...cardContext(context)} row={row} length={lengthOf} />)}>
            Earlier today<span>{earlier.said}</span>
          </Fold>
        )}
        {timed.map((row) => <Row key={row.key} {...cardContext(context)} row={row} length={lengthOf} />)}
        {everyday && (
          <Fold
            id={`every-${day}`} open={isOpen(`every-${day}`)} context={context} icon={<Repeat size={14} aria-hidden />}
            rows={[
              ...everyday.any.map((one) => <AnyRow key={one.key} entry={one} context={context} label="Any time" />),
              ...rowsOf(everyday.items, null).map((row) => <Row key={row.key} {...cardContext(context)} row={row} length={lengthOf} />),
            ]}
          >
            <span data-testid="every-day-line">{everyday.said}</span>
          </Fold>
        )}
      </ul>
    </section>
  )
}

/* ── Days with nothing on them ──────────────────────────────────────────────── */

const quietName = (first: string, last: string, today: string): string => {
  if (first === last) return first === today || dayName(first, today) === "Tomorrow" ? `${dayName(first, today)}, ${dayFull(first)}` : dayFull(first)
  return `${weekdayShort(first)} ${dayMonth(first)} – ${weekdayShort(last)} ${dayMonth(last)}`
}

/** What a day off says: its own name, or just that it is a day off. */
const offText = (off: string): string => (off === DAYS_OFF || off === NO_TASKS ? "Day off" : off)

export function QuietLine({ entry, context }: { entry: AgendaQuiet; context: AgendaContext }) {
  const { first, last, off } = entry
  const name = quietName(first, last, context.today)
  return (
    <section aria-label={name} className="cal-ag__day cal-ag__quiet" data-testid={`agenda-quiet-${first}`}>
      <h2 className="cal-ag__h">
        <button type="button" className="cal-ag__n" aria-label={`${name}. Open the day`} onClick={() => context.onOpenDay(first)}>
          <span>{name}</span>
        </button>
        <span className="cal-ag__q">{off === undefined ? "Nothing planned" : offText(off)}</span>
      </h2>
    </section>
  )
}
