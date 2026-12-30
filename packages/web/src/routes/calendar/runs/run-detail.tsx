import type { RunWire } from "@/lib/calendar-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RotateCcw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { WITHHELD } from "../labels"
import { writeError } from "../use-calendar"
import { ChangeGroup, ChangeRow } from "./change-row"
import { RunFacts } from "./run-facts"
import { askedText, changeSpan, leftText, outcomeText, runBadge } from "./run-text"
import { useRun } from "./use-runs"
import { Banner } from "@/components/ui/banner"

/** The run's own account of itself, what it decided against included. */
function Words({ run }: { run: RunWire }) {
  if (run.reasonWithheld) return <p className="text-[12.5px] text-[var(--text-primary)]"><span className="font-semibold">Its reasons: </span>{WITHHELD}</p>
  return run.summary ? <p className="break-words whitespace-pre-line text-[13px] text-[var(--text-primary)]">{run.summary}</p> : null
}

function Undo({ run, undoable, onUndo }: { run: RunWire; undoable: boolean; onUndo: () => void }) {
  if (run.status !== "applied" || run.changes.length === 0) return null
  if (!undoable) return <p className="text-[12px] text-[var(--text-secondary)]">Only the last applied run can be undone, and not while another is going.</p>
  return (
    <Button variant="secondary" onClick={onUndo} className="self-start max-[700px]:!h-11 max-[700px]:w-full">
      <RotateCcw aria-hidden />
      Undo run…
    </Button>
  )
}

function Detail({ run, undoable, onUndo }: { run: RunWire; undoable: boolean; onUndo: () => void }) {
  const zone = useTimeZone()
  const badge = runBadge(run)
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="run-detail">
      <p className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-[var(--text-primary)]">
        <Badge variant={badge.tone}>{badge.label}</Badge>
        {outcomeText(run, run.changes.length)}
      </p>
      <RunFacts run={run} />
      <Words run={run} />
      <ChangeGroup label="Changed" count={run.changes.length}>
        {run.changes.map((change) => (
          <ChangeRow key={`${change.op} ${change.todoId} ${change.blockId}`} todoId={change.todoId} title={change.title} {...changeSpan(change, zone)} why={change.why} />
        ))}
      </ChangeGroup>
      <ChangeGroup label="Not applied" count={run.rejected.length}>
        {run.rejected.map((item, index) => (
          <ChangeRow key={index} todoId={item.change.todoId} title={item.title} to={askedText(item.change.op)} why={item.reason} />
        ))}
      </ChangeGroup>
      <ChangeGroup label="Left at risk" count={run.atRisk.length}>
        {run.atRisk.map((item, index) => <ChangeRow key={index} todoId={item.todoId} title={item.title} to={leftText(item, zone)} />)}
      </ChangeGroup>
      <Undo run={run} undoable={undoable} onUndo={onUndo} />
    </div>
  )
}

/** One run: what set it off, what it did and why, what it could not do, and its undo. */
export function RunDetail({ owner, runId, ...rest }: { owner: string | undefined; runId: string; undoable: boolean; onUndo: () => void }) {
  const read = useRun(owner, runId)
  if (read.data) return <Detail run={read.data} {...rest} />
  return read.isError
    ? <Banner level="warning" role="alert">Couldn&apos;t load this run. {writeError(read.error)}</Banner>
    : <p role="status" className="text-[13px] text-[var(--text-secondary)]">Loading the run…</p>
}
