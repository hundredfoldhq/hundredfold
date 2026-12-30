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
import { cancelledWords } from "@/lib/orders"
import { useEditor } from "../editors/editor-host"
import { SeriesEditor } from "../series/series-editor"
import { seriesTitle } from "../series/series-text"
import { todayIn } from "../time"
import { useToday } from "../use-calendar"
import { useMayOrder } from "../use-may-order"
import { HeldSeries, HeldTodo } from "./held-detail"
import { riskRows, type RiskRow } from "./risk-rows"

type RowProps = React.ComponentProps<"button"> & { row: RiskRow; calendarZone: string; board: BoardLook }

/** What a row or its detail says of it. A held one's line names all it waits on, and its deadline where that is at risk. */
function useRiskWords({ item, ends, deadline }: RiskRow, calendarZone: string): { state: string; detail: string } {
  const mine = useMayOrder(item.board)
  const zone = useTimeZone()
  const line = riskLine(item, zone, calendarZone, mine)
  if (item.kind !== "held") return line
  const late = deadline && riskLine(deadline, zone, calendarZone)
  return { state: line.state, detail: [cancelledWords(ends), late && [late.state, late.detail].filter(Boolean).join(" · ")].filter(Boolean).join(". ") }
}

const titleOf = (item: AtRiskWire): string => item.title ?? item.todoId ?? "Repeating Todo"

const Row = forwardRef<HTMLButtonElement, RowProps>(function Row({ row, calendarZone, board, ...props }, ref) {
  const { state, detail } = useRiskWords(row, calendarZone)
  const { item } = row
  return (
    <button ref={ref} type="button" className="cal-li" title={item.todoId} {...props}>
      <b className="cal-dot" {...boardProps(board)} aria-hidden />
      <span className="cal-li__t">{titleOf(item)}{item.todoId && <span className="sr-only"> {item.todoId}</span>}<small>{[board.project && board.said, state, detail].filter(Boolean).join(". ")}</small></span>
    </button>
  )
})

type OpenRepeat = (series: SeriesWire, ending?: boolean) => void

interface DetailProps { row: RiskRow; calendarZone: string; sheet: boolean; owner: string | undefined; openRepeat: OpenRepeat; onClose: () => void }

/** Why a Todo at risk of its deadline is, and the ways out (FR-032, FR-033). */
function Why({ item }: { item: AtRiskWire & { todoId: string } }) {
  const why = useBlockSchedule(item.todoId).data?.riskReason
  const mine = useMayOrder(item.board)
  return (
    <>
      {why && <p className="cal-said2"><span className="font-semibold text-[var(--text-primary)]">Why: </span>{why}</p>}
      {item.kind === "deadline" && <QuickFixes todoId={item.todoId} mayOrder={mine} />}
    </>
  )
}

/** What there is to do about it: the choices a held one waits for, or the way to its Todo. */
function Ways({ row, sheet, owner, openRepeat, onClose }: Omit<DetailProps, "calendarZone">) {
  const navigate = useNavigate()
  const { item, ends } = row
  if (item.kind === "held") {
    return item.todoId === undefined
      ? <HeldSeries item={item} ends={ends} sheet={sheet} owner={owner} openRepeat={openRepeat} onClose={onClose} />
      : <HeldTodo item={item} ends={ends} sheet={sheet} onClose={onClose} />
  }
  return (
    <>
      <Why item={item} />
      <div className="cal-pop__f">
        <button type="button" className="cal-bt cal-bt--soft max-[700px]:!h-11 max-[700px]:flex-1" onClick={() => { onClose(); void navigate(`/todos/${encodeURIComponent(item.todoId)}`) }}>Open Todo</button>
      </div>
    </>
  )
}

/** Why it is at risk and what there is to do. */
function RiskDetail({ row, calendarZone, ...props }: DetailProps) {
  const line = useRiskWords(row, calendarZone)
  return (
    <div className="cal cal-pop" data-testid="risk-detail">
      <div>
        <div className="cal-pop__h"><h3>{titleOf(row.item)}</h3></div>
        <p className="cal-said2">{row.item.todoId ?? "Repeating Todo"}</p>
        <p className="text-[13px]"><span className="font-semibold">{line.state}</span>{line.detail && ` · ${line.detail}`}</p>
      </div>
      <Ways row={row} {...props} />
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
  const open: OpenRepeat = (one, ending) => editor.open((close) => <SeriesEditor series={one} day={todayIn(zone, now)} owner={owner} sheet={sheet} ending={ending} onClose={close} />)
  return (
    <ul className="cal-list">
      {series.map((one) => <StackRow key={one.id} series={one} onOpen={() => open(one)} />)}
      {riskRows(data.atRisk).map((row) => (
        <li key={row.key}>
          <Anchored sheet={sheet} label={`${titleOf(row.item)}: at risk`} trigger={<Row row={row} calendarZone={data.timeZone} board={boardLook(data, row.item.board, row.item.project)} />}>
            {(close) => <RiskDetail row={row} calendarZone={data.timeZone} sheet={sheet} owner={owner} openRepeat={open} onClose={close} />}
          </Anchored>
        </li>
      ))}
    </ul>
  )
}
