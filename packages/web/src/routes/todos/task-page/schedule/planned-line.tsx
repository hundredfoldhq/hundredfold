import { useState } from "react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Ban } from "@/components/ui/icon"
import { endName, openWords, type OrderEnd, type OrderState } from "@/lib/orders"
import { CALENDAR_TAB_HREF } from "@/lib/todos-tab-entry"
import type { PlannedWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { boardLook, boardProps, NO_BOARD } from "@/routes/calendar/board"
import { formatMinutes } from "./duration"
import { blockText } from "./planned-text"
import { useOpenRepeat } from "./repeat-line"
import type { useTodoSchedule } from "./use-todo-schedule"

/* A Todo's Planned line: whether it is on the calendar, and when. It is a panel of its own, apart from Start after and
 * Due, which limit the plan and are not the plan (plan call C62). The gateway decides what a reader may be told: with
 * no calendar to read, it says only what is about the Todo, or nothing. */

type Schedule = ReturnType<typeof useTodoSchedule>

type PlannedBlock = PlannedWire & { state: "planned" }

const ROW = "flex min-h-[30px] items-center rounded-[6px] px-2.5 py-1 tabular-nums"

/** One of its blocks, tinted in its board's colour, and solid while it is under way, as the calendar draws it. */
function BlockRow({ block, zone }: { block: PlannedBlock["blocks"][number]; zone: string }) {
  const now = Date.now()
  const going = Date.parse(block.start) <= now && now < Date.parse(block.end)
  return (
    <span className={`${ROW} ${going ? "bg-[var(--b)] font-semibold text-white" : "bg-[color-mix(in_oklab,var(--b)_13%,var(--surface))] font-medium text-[color-mix(in_oklab,var(--b)_62%,var(--foreground))]"}`}>
      {blockText(block, zone)}
    </span>
  )
}

function Blocks({ view, planned }: { view: TodoScheduleWire; planned: PlannedBlock }) {
  const [open, setOpen] = useState(false)
  const [next, ...more] = planned.blocks
  if (!next) return null
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-[13px]" data-testid="rail-planned-blocks">
      {planned.atFixedTime && <p className="text-[12px] text-[var(--text-secondary)]">At its fixed time:</p>}
      <BlockRow block={next} zone={planned.timeZone} />
      {open && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0" data-testid="rail-planned-all">
          {more.map((block) => <li key={block.id} className="flex flex-col"><BlockRow block={block} zone={planned.timeZone} /></li>)}
        </ul>
      )}
      {more.length > 0 && (
        <button
          type="button"
          aria-expanded={open}
          data-testid="rail-planned-more"
          onClick={() => setOpen(!open)}
          className="focus-outline w-fit rounded-[var(--radius-sm)] px-2.5 py-0.5 text-left text-[12px] text-[var(--text-secondary)] underline-offset-2 hover:underline max-[700px]:min-h-11"
        >
          {open ? "Hide" : `and ${more.length} more`}
        </button>
      )}
      {planned.atFixedTime && <p className="text-[12px] text-[var(--text-secondary)]">Change it under Fixed time.</p>}
      {planned.preferredNote && (
        <p className="text-[12px] text-[var(--text-secondary)]" data-testid="rail-planned-preferred">{planned.preferredNote}</p>
      )}
      {planned.rest && (
        <p className="text-[12px] text-[var(--text-secondary)]" data-testid="rail-planned-rest">
          {formatMinutes(planned.rest.min)} not placed: {planned.rest.text}
        </p>
      )}
      {planned.rest && <div className="px-0.5"><Awaited view={view} text={planned.rest.text} /></div>}
    </div>
  )
}

/** The orders something can still be waiting for. */
const WAITED: ReadonlySet<OrderState> = new Set(["counts", "held", "not_planned"])

/**
 * Those of what it comes after that the line says it waits for: it names them as `endName` does. The longest name is
 * looked for first and taken out of the text, so that a name inside another one is not found there.
 */
function awaited(view: TodoScheduleWire, text: string): OrderEnd[] {
  const ends = (view.orders?.after ?? []).flatMap(({ earlier, state }) => (earlier && WAITED.has(state) ? [earlier] : []))
  let rest = text
  const named = new Set<string>()
  for (const end of [...ends].sort((a, b) => endName(b).length - endName(a).length)) {
    if (!rest.includes(endName(end))) continue
    named.add(end.id)
    rest = rest.split(endName(end)).join("\n")
  }
  return [...new Map(ends.filter((end) => named.has(end.id)).map((end) => [end.id, end])).values()]
}

const OPEN = "focus-outline mr-3 inline-flex min-h-6 w-fit items-center rounded-sm text-[12px] font-semibold text-[var(--accent)] outline-none hover:underline max-[700px]:min-h-11"

/** The way to what it is waiting for (FR-041). */
function Awaited({ view, text }: { view: TodoScheduleWire; text: string }) {
  const openRepeat = useOpenRepeat()
  const ends = awaited(view, text)
  if (ends.length === 0) return null
  return (
    <span className="flex flex-wrap" data-testid="rail-planned-awaited">
      {ends.map((end) => (
        <Link
          key={end.id} className={OPEN} aria-label={openWords(end).name}
          to={end.type === "todo" ? `/todos/${encodeURIComponent(end.id)}` : CALENDAR_TAB_HREF}
          onClick={end.type === "series" ? (event) => openRepeat({ owner: view.owner, seriesId: end.id }, event) : undefined}
        >
          {openWords(end).said}
        </Link>
      ))}
    </span>
  )
}

function Actions({ view, schedule, planned, editable }: { view: TodoScheduleWire; schedule: Schedule; planned: PlannedWire; editable: boolean }) {
  // Remove takes what has not started, and a Todo at its fixed time changes that time instead.
  const remove = editable && planned.state === "planned" && planned.removable > 0 && !planned.atFixedTime
  // Auto-schedule is off, and only the Todo's own time could put it on the calendar.
  const again = editable && !view.autoSchedule && view.fixedStart === null
  if (!remove && !again) return null
  const button = (testId: string, label: string, patch: Parameters<Schedule["save"]>[0]) => (
    <Button variant="secondary" size="sm" disabled={schedule.saving} data-testid={testId} className="max-[700px]:!h-11" onClick={() => schedule.save(patch)}>
      {label}
    </Button>
  )
  return (
    <div className="flex flex-wrap gap-1.5">
      {remove && button("rail-planned-remove", "Remove from calendar", { removeFromCalendar: true })}
      {again && button("rail-planned-schedule", "Schedule it", { autoSchedule: true })}
    </div>
  )
}

function Undo({ undo }: { undo: NonNullable<Schedule["undo"]> }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--text-secondary)]" data-testid="rail-planned-undo">
      {undo.text}.
      <button
        type="button" disabled={undo.running} onClick={undo.run}
        className="focus-outline rounded-[var(--radius-sm)] font-semibold text-[var(--accent)] hover:underline max-[700px]:min-h-11"
      >
        Undo
      </button>
    </p>
  )
}

export function PlannedLine({ view, schedule, editable }: { view: TodoScheduleWire; schedule: Schedule; editable: boolean }) {
  const planned = view.planned
  if (!planned) return null
  const { style } = boardProps(view.board ? boardLook({ boards: [view.board] }, view.board.slug) : NO_BOARD)
  return (
    <section data-testid="rail-planned" aria-label="Planned" style={style} className="my-3 flex flex-col gap-2">
      <h4 className="text-[13px] font-semibold text-[var(--text-primary)]">Planned</h4>
      {planned.state === "planned"
        ? <Blocks view={view} planned={planned} />
        : (
          <p data-testid="rail-planned-none" className="flex items-start gap-1.5 text-[13px] text-[var(--text-secondary)]">
            <Ban size={14} aria-hidden className="mt-[3px] flex-none" />
            <span><span className="font-medium">Not scheduled</span>: {planned.text}</span>
          </p>
        )}
      {planned.state === "not_scheduled" && planned.why === "waiting_for_order" && <div className="pl-5"><Awaited view={view} text={planned.text} /></div>}
      <Actions view={view} schedule={schedule} planned={planned} editable={editable} />
      {schedule.undo && <Undo undo={schedule.undo} />}
    </section>
  )
}
