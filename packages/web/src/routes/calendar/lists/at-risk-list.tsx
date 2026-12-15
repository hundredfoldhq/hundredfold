import { forwardRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import type { AtRiskWire, SeriesWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { ExternalLink, TriangleAlert } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { Anchored } from "../detail/anchored"
import { useBlockSchedule } from "../detail/block-facts"
import { QuickFixes } from "../detail/quick-fixes"
import { riskLine } from "../labels"
import { SeriesEditor } from "../series/series-editor"
import { seriesTitle } from "../series/series-text"
import { todayIn } from "../time"
import { useToday } from "../use-calendar"
import { Section } from "./section"

const RANK: Record<AtRiskWire["kind"], number> = { deadline: 0, conflict: 1, unplaced: 2, needs_estimate: 3 }

/** One row a Todo: its most pressing entry, a deadline first. */
export function byTodo(items: AtRiskWire[]): AtRiskWire[] {
  const rows = new Map<string, AtRiskWire>()
  for (const item of [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind])) {
    if (!rows.has(item.todoId)) rows.set(item.todoId, item)
  }
  return [...rows.values()]
}

const ROW = "focus-outline block min-h-11 w-full min-w-0 rounded-[var(--radius-sm)] border border-[var(--warning)] bg-[var(--bg)] px-2 py-1 text-left outline-none"

function RiskLine({ state, detail }: { state: string; detail: string }) {
  return (
    <span className="flex items-start gap-1 text-[11.5px] text-[var(--text-secondary)]">
      <TriangleAlert size={12} aria-hidden className="mt-0.5 flex-none" />
      <span className="min-w-0">
        <span className="font-semibold text-[var(--text-primary)]">{state}</span>
        {detail && ` · ${detail}`}
      </span>
    </span>
  )
}

type RowProps = React.ComponentProps<"button"> & { item: AtRiskWire; calendarZone: string }

const Row = forwardRef<HTMLButtonElement, RowProps>(function Row({ item, calendarZone, ...props }, ref) {
  const line = riskLine(item, useTimeZone(), calendarZone)
  return (
    <button ref={ref} type="button" className={ROW} {...props}>
      <span className="block truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
        <span className="font-[family-name:var(--font-code)] text-[11px] text-[var(--text-secondary)]">{item.todoId} </span>
        {item.title}
      </span>
      <RiskLine state={line.state} detail={line.detail} />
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
    <div className="flex flex-col gap-2.5" data-testid="risk-detail">
      <div>
        <p className="text-[11.5px] text-[var(--text-secondary)]">{item.todoId}</p>
        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">{item.title}</h3>
        <p className="text-[12px] text-[var(--text-primary)]"><span className="font-semibold">{line.state}</span>{line.detail && ` · ${line.detail}`}</p>
      </div>
      {why && <p className="rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] p-2 text-[12px] text-[var(--text-primary)]"><span className="font-semibold">Why: </span>{why}</p>}
      {item.kind === "deadline" && <QuickFixes todoId={item.todoId} />}
      <Button variant="secondary" onClick={() => { onClose(); void navigate(`/todos/${encodeURIComponent(item.todoId)}`) }} className="w-full max-[700px]:!h-11">
        <ExternalLink aria-hidden />
        Open Todo
      </Button>
    </div>
  )
}

/** A must-do repeating Todo whose stack is full (FR-044): opening it is where the limit, a pause and an end are. */
function StackRow({ series, onOpen }: { series: SeriesWire; onOpen: () => void }) {
  const risk = series.atRisk!
  return (
    <li>
      <button type="button" className={ROW} onClick={onOpen} aria-label={`${seriesTitle(series)}, repeating: stack full. Edit`}>
        <span className="block truncate text-[12.5px] font-semibold text-[var(--text-primary)]">{seriesTitle(series)}</span>
        <RiskLine state="Stack full" detail={`${risk.open} open, ${risk.waiting} waiting`} />
      </button>
    </li>
  )
}

export function AtRiskList({ items, series, owner, calendarZone, sheet }: {
  items: AtRiskWire[]
  series: readonly SeriesWire[]
  owner: string | undefined
  calendarZone: string
  sheet: boolean
}) {
  const rows = byTodo(items)
  const { zone, now } = useToday()
  // Held here, not by its row: the row goes as soon as a refetch finds room in the stack, and what is typed must not.
  const [editing, setEditing] = useState<SeriesWire | null>(null)
  return (
    <>
      {rows.length + series.length > 0 && (
        <Section icon={TriangleAlert} title="At risk" count={rows.length + series.length}>
          {series.map((one) => <StackRow key={one.id} series={one} onOpen={() => setEditing(one)} />)}
          {rows.map((item) => (
            <li key={item.todoId}>
              <Anchored sheet={sheet} label={`${item.title ?? item.todoId}: at risk`} trigger={<Row item={item} calendarZone={calendarZone} />}>
                {(close) => <RiskDetail item={item} calendarZone={calendarZone} onClose={close} />}
              </Anchored>
            </li>
          ))}
        </Section>
      )}
      {editing && <SeriesEditor series={editing} day={todayIn(zone, now)} owner={owner} sheet={sheet} onClose={() => setEditing(null)} />}
    </>
  )
}
