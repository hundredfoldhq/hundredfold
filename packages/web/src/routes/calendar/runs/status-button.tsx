import { useState } from "react"
import { Check, RefreshCw, TriangleAlert } from "@/components/ui/icon"
import { Anchored } from "../detail/anchored"
import { useCalendarSettings, useToday } from "../use-calendar"
import { schedulerState } from "./run-text"
import { RunsDialog, type RunsView } from "./runs-dialog"
import { StatusPanel, type StatusProps } from "./status-panel"
import { statusWords, type StatusWords } from "./status-text"

const ICON = { quiet: Check, news: RefreshCw, warn: TriangleAlert } as const

/** How the scheduler and the sync stand, in a word or two. */
export function useStatus({ data, owner }: Pick<StatusProps, "data" | "owner">) {
  const at = useToday()
  const { configProblems = [], runsHeld = null } = useCalendarSettings(owner).data ?? {}
  const state = schedulerState({ lastRun: data.lastRun, nextRunAt: data.nextRunAt, configProblems, runsHeld }, at)
  return { state, words: statusWords(state, data.changedSinceSeen, data.sync) }
}

/** The scheduler's one button (rule 3): how it stands, with everything else about it behind the press. `face` draws it
 *  otherwise: a phone's subtitle, a row at the foot of the sidebar. */
export function StatusButton({ face, ...props }: StatusProps & { face?: (words: StatusWords) => React.ReactElement<{ onClick?: React.MouseEventHandler }> }) {
  const { data, owner, sheet } = props
  const { state, words } = useStatus(props)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<RunsView | null>(null)
  const Icon = ICON[words.tone]
  const trigger = face?.(words) ?? (
    <button type="button" aria-label={`Scheduler: ${words.label}`} data-testid="scheduler-status" className={`cal-bt cal-bt--quiet ${words.tone === "warn" ? "cal-bt--warn" : ""}`}>
      <Icon size={14} aria-hidden />
      <span className="cal-bar__word">{words.label}</span>
    </button>
  )
  // What it opens next is a dialog of its own, over the page and not over this.
  const go = (next: RunsView) => { setOpen(false); setView(next) }
  return (
    <>
      <Anchored sheet={sheet} side="bottom" label="Scheduler" trigger={trigger} open={open} onOpenChange={setOpen}>
        {(close) => <StatusPanel {...props} state={state} go={go} onClose={close} />}
      </Anchored>
      {view && <RunsDialog owner={owner} timeZone={data.timeZone} sheet={sheet} start={view} onClose={() => setView(null)} />}
    </>
  )
}
