import { markChangesSeen, type BlockChangeWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Check, RotateCcw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { CHANGE_GROUPS, startsAt } from "../labels"
import { useCalendarWrite } from "../use-calendar"
import { ChangeGroup, ChangeRow } from "./change-row"
import { RunFacts } from "./run-facts"
import { useRun } from "./use-runs"

function Change({ change }: { change: BlockChangeWire }) {
  const zone = useTimeZone()
  const start = startsAt(change.start, zone)
  const from = change.kind === "removed" ? start : change.from ? startsAt(change.from.start, zone) : undefined
  return (
    <ChangeRow todoId={change.todoId} title={change.title} from={from} to={change.kind === "removed" ? "Removed" : start} why={change.reason} withheld={change.reasonWithheld} />
  )
}

function LastRun({ owner, runId }: { owner: string | undefined; runId: string }) {
  const run = useRun(owner, runId).data
  if (!run) return null
  return (
    <section aria-label="The last run" className="border-t border-[var(--separator)] pt-2">
      <h4 className="pb-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">The last run</h4>
      <RunFacts run={run} />
    </section>
  )
}

/** What moved since the owner last looked (FR-034), and the run that may have moved it. */
export function Review({ changes, owner, runId, onUndo, onClose }: {
  changes: BlockChangeWire[]
  owner: string | undefined
  runId: string | undefined
  onUndo?: () => void
  onClose: () => void
}) {
  const write = useCalendarWrite()
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="changes-review">
      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Changes since you last looked</h3>
      {CHANGE_GROUPS.map(({ kind, label }) => {
        const own = changes.filter((change) => change.kind === kind)
        return <ChangeGroup key={kind} label={label} count={own.length}>{own.map((change) => <Change key={change.blockId} change={change} />)}</ChangeGroup>
      })}
      {runId && <LastRun owner={owner} runId={runId} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {onUndo ? <Button variant="secondary" onClick={() => { onClose(); onUndo() }} className="max-[700px]:!h-11"><RotateCcw aria-hidden />Undo run…</Button> : <span />}
        <Button disabled={write.pending} onClick={() => write.run(() => markChangesSeen(owner), onClose)} className="max-[700px]:!h-11">
          <Check aria-hidden />
          Mark reviewed
        </Button>
      </div>
      {write.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{write.error}</p>}
    </div>
  )
}
