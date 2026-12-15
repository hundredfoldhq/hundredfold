import { useState } from "react"
import type { CalendarWire } from "@/lib/calendar-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Clock, RefreshCw, RotateCcw, Sparkles, TriangleAlert } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { Anchored } from "../detail/anchored"
import { changesTitle } from "../labels"
import { useCalendarSettings, useToday } from "../use-calendar"
import { Review } from "./review"
import { answerBeside, schedulerState, type SchedulerState } from "./run-text"
import { RunsDialog, type RunsView } from "./runs-dialog"
import { useRunNow } from "./use-runs"

const TOUCH = "max-[700px]:!h-11"
const TOUCH_ICON = "max-[700px]:!size-11"

interface BarProps {
  data: CalendarWire
  owner: string | undefined
  sheet: boolean
}

/** "Scheduler moved N blocks · Review / Undo" (FR-034, call C17). Undo is for a run, so only after one that did something. */
function Moved({ data, owner, sheet, onUndo }: BarProps & { onUndo?: () => void }) {
  const changes = data.changedSinceSeen
  if (changes.length === 0 && !onUndo) return null
  return (
    <div className="flex min-w-0 flex-auto flex-wrap items-center justify-end gap-1.5">
      {changes.length > 0 && <p className={cn("min-w-0 flex-1 text-[12.5px] font-semibold text-[var(--text-primary)]", sheet ? "basis-36" : "basis-48")}>{changesTitle(changes)}</p>}
      {changes.length > 0 && (
        <Anchored sheet={sheet} side="bottom" label="Changes since you last looked" trigger={<Button variant="secondary" size="sm" className={TOUCH}>Review</Button>}>
          {(close) => <Review changes={changes} owner={owner} runId={data.lastRun?.id} onUndo={onUndo} onClose={close} />}
        </Anchored>
      )}
      {onUndo && <Button variant="ghost" size="sm" onClick={onUndo} aria-label="Undo the last run" className={TOUCH}><RotateCcw aria-hidden />Undo</Button>}
    </div>
  )
}

/** What is wrong in the config file, and apart from it what holds the runs though the file is not at fault. */
function Problems({ problems, runsHeld }: { problems: readonly string[]; runsHeld: string | null }) {
  return (
    <>
      {problems.length > 0 && (
        <ul aria-label="Problems in the config file" className="w-full list-disc pl-5 text-[12px] text-[var(--text-primary)]">
          {problems.map((problem) => <li key={problem} className="break-words">{problem}</li>)}
        </ul>
      )}
      {runsHeld && <p className="w-full break-words text-[12px] text-[var(--text-primary)]">{runsHeld}</p>}
    </>
  )
}

/** How the scheduler stands, in words as well as its badge's colour. */
function Standing({ state }: { state: SchedulerState }) {
  const Icon = state.warn ? TriangleAlert : Sparkles
  return (
    <>
      <Icon size={15} aria-hidden className="flex-none text-[var(--text-primary)]" />
      <div role="status" className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
          Scheduler
          <Badge variant={state.tone} className="bg-[var(--bg)]">{state.label}</Badge>
        </p>
        <p className="text-[11.5px] tabular-nums text-[var(--text-primary)]">{state.line}</p>
      </div>
    </>
  )
}

/** The last run, when there is something of it to take back. */
const undoableOf = (lastRun: CalendarWire["lastRun"]): string | null =>
  (lastRun?.status === "applied" && lastRun.changeCount > 0 ? lastRun.id : null)

/** The scheduler: how it stands, when it last ran and next will, Run now, its history, and what it has moved. */
export function SchedulerBar({ data, owner, sheet }: BarProps) {
  const at = useToday()
  const { configProblems = [], runsHeld = null } = useCalendarSettings(owner).data ?? {}
  const [view, setView] = useState<RunsView | null>(null)
  const { lastRun, nextRunAt } = data
  const now = useRunNow(owner, lastRun)
  const state = schedulerState({ lastRun, nextRunAt, configProblems, runsHeld }, at)
  const answer = answerBeside(now.message, state.held)
  const runId = undoableOf(lastRun)
  return (
    <section
      aria-label="Scheduler"
      data-testid="scheduler-bar"
      className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--radius-lg)] px-3 py-2", state.warn ? "bg-[var(--danger-soft)]" : "bg-[var(--accent-soft)]")}
    >
      <div className={cn("flex min-w-0 items-center gap-2", sheet ? "flex-[1_1_100%]" : "flex-initial")}>
        <Standing state={state} />
        <Button variant="ghost" size="icon-sm" aria-label="Run the scheduler now" title="Run the scheduler now" disabled={now.pending} onClick={now.press} className={TOUCH_ICON}><RefreshCw aria-hidden /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Calendar history" title="Calendar history" onClick={() => setView({ at: "runs" })} className={TOUCH_ICON}><Clock aria-hidden /></Button>
      </div>
      <Moved data={data} owner={owner} sheet={sheet} onUndo={runId ? () => setView({ at: "undo", runId }) : undefined} />
      {state.held && <Problems problems={configProblems} runsHeld={runsHeld} />}
      {answer && <p role="alert" className="w-full text-[12px] text-[var(--text-primary)]">{answer}</p>}
      {view && <RunsDialog owner={owner} timeZone={data.timeZone} sheet={sheet} start={view} onClose={() => setView(null)} />}
    </section>
  )
}
