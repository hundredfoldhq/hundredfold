import { forwardRef, useRef } from "react"
import { useNavigate } from "react-router-dom"
import type { AtRiskWire, CalendarWire, SeriesWire } from "@/lib/calendar-api"
import { Repeat } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { boardLook, boardProps, type BoardLook } from "../board"
import { Anchored } from "../detail/anchored"
import { useBlockSchedule } from "../detail/block-facts"
import { QuickFixes } from "../detail/quick-fixes"
import { riskLine } from "../labels"
import { useEditor } from "../editors/editor-host"
import { SeriesEditor } from "../series/series-editor"
import { seriesTitle } from "../series/series-text"
import { todayIn } from "../time"
import { useToday } from "../use-calendar"

const RANK: Record<AtRiskWire["kind"], number> = { deadline: 0, conflict: 1, unplaced: 2, needs_estimate: 3 }

/** One row a Todo: its most pressing entry, a deadline first. */
export function byTodo(items: AtRiskWire[]): AtRiskWire[] {
  const rows = new Map<string, AtRiskWire>()
  for (const item of [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind])) {
    if (!rows.has(item.todoId)) rows.set(item.todoId, item)
  }
  return [...rows.values()]
}

type RowProps = React.ComponentProps<"button"> & { item: AtRiskWire; calendarZone: string; board: BoardLook }

const Row = forwardRef<HTMLButtonElement, RowProps>(function Row({ item, calendarZone, board, ...props }, ref) {
  const { state, detail } = riskLine(item, useTimeZone(), calendarZone)
  return (
    <button ref={ref} type="button" className="cal-li" title={item.todoId} {...props}>
      <b className="cal-dot" {...boardProps(board)} aria-hidden />
      <span className="cal-li__t">{item.title}<span className="sr-only"> {item.todoId}</span><small>{[board.project && board.said, state, detail].filter(Boolean).join(". ")}</small></span>
    </button>
  )
})

/** Why a Todo is at risk and the ways out (FR-032, FR-033). */
function RiskDetail({ item, calendarZone, onClose }: { item: AtRiskWire; calendarZone: string; onClose: () => void }) {
  const zone = useTimeZone()
  const navigate = useNavigate()
  const line = riskLine(item, zone, calendarZone)
  const view = useBlockSchedule(item.todoId).data
  const why = view?.riskReason
  return (
    <div className="cal cal-pop" data-testid="risk-detail">
      <div>
        <div className="cal-pop__h"><h3>{item.title}</h3></div>
        <p className="cal-said2">{item.todoId}</p>
        <p className="text-[13px]"><span className="font-semibold">{line.state}</span>{line.detail && ` · ${line.detail}`}</p>
      </div>
      {why && <p className="cal-said2"><span className="font-semibold text-[var(--text-primary)]">Why: </span>{why}</p>}
      {item.kind === "deadline" && <QuickFixes todoId={item.todoId} />}
      <div className="cal-pop__f">
        <button type="button" className="cal-bt cal-bt--soft max-[700px]:!h-11 max-[700px]:flex-1" onClick={() => { onClose(); void navigate(`/todos/${encodeURIComponent(item.todoId)}`) }}>Open Todo</button>
      </div>
    </div>
  )
}

/** A must-do repeating Todo whose stack is full (FR-044): opening it is where the limit, a pause and an end are. */
function StackRow({ series, onOpen }: { series: SeriesWire; onOpen: () => void }) {
  const risk = series.atRisk!
  return (
    <li>
      <button type="button" className="cal-li" onClick={onOpen} aria-label={`${seriesTitle(series)}, repeating: stack full. Edit`}>
        <Repeat size={14} aria-hidden />
        <span className="cal-li__t">{seriesTitle(series)}<small>Stack full. {risk.open} open, {risk.waiting} waiting</small></span>
      </button>
    </li>
  )
}

interface ListProps {
  data: Pick<CalendarWire, "atRisk" | "boards" | "timeZone">
  series: readonly SeriesWire[]
  owner: string | undefined
  sheet: boolean
}

/** What is at risk: repeating Todos with no room for more, then one row a Todo. */
export function AtRiskList({ data, series, owner, sheet }: ListProps) {
  const { zone, now } = useToday()
  // Beside nothing, and the list's, not its row's: the row goes as soon as a refetch finds room in the stack.
  const editor = useEditor(useRef<HTMLElement>(null))
  const open = (one: SeriesWire) => editor.open((close) => <SeriesEditor series={one} day={todayIn(zone, now)} owner={owner} sheet={sheet} onClose={close} />)
  return (
    <ul className="cal-list">
      {series.map((one) => <StackRow key={one.id} series={one} onOpen={() => open(one)} />)}
      {byTodo(data.atRisk).map((item) => (
        <li key={item.todoId}>
          <Anchored sheet={sheet} label={`${item.title ?? item.todoId}: at risk`} trigger={<Row item={item} calendarZone={data.timeZone} board={boardLook(data, item.board, item.project)} />}>
            {(close) => <RiskDetail item={item} calendarZone={data.timeZone} onClose={close} />}
          </Anchored>
        </li>
      ))}
    </ul>
  )
}
