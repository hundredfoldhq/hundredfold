import { markChangesSeen, type BlockChangeWire, type RunWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Check, RotateCcw, Sparkles } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { cn } from "@/lib/utils"
import { Anchored } from "./detail/anchored"
import { CHANGE_GROUPS, changesTitle, startsAt } from "./labels"
import { clock, zoned } from "./time"
import { useCalendarWrite } from "./use-calendar"

function Change({ change }: { change: BlockChangeWire }) {
  const zone = useTimeZone()
  return (
    <li className="rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2 py-1 text-[12px] text-[var(--text-primary)]">
      <p className="truncate font-semibold">
        <span className="font-[family-name:var(--font-code)] text-[11px] font-normal text-[var(--text-secondary)]">{change.todoId} </span>
        {change.title}
      </p>
      <p className="tabular-nums text-[var(--text-secondary)]">
        {change.from && <><s>{startsAt(change.from.start, zone)}</s> → </>}
        {change.kind === "removed" ? <><s>{startsAt(change.start, zone)}</s> · Removed</> : <span className="font-semibold text-[var(--text-primary)]">{startsAt(change.start, zone)}</span>}
      </p>
      {change.reason && <p><span className="font-semibold">Why </span>{change.reason}</p>}
    </li>
  )
}

function Review({ changes, owner, onUndo, onClose }: { changes: BlockChangeWire[]; owner: string | undefined; onUndo?: () => void; onClose: () => void }) {
  const write = useCalendarWrite()
  return (
    <div className="flex flex-col gap-2" data-testid="changes-review">
      <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">Changes since you last looked</h3>
      {CHANGE_GROUPS.map((group) => {
        const own = changes.filter((change) => change.kind === group.kind)
        if (own.length === 0) return null
        return (
          <section key={group.kind} aria-label={group.label}>
            <h4 className="pb-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">{group.label} {own.length}</h4>
            <ul className="flex flex-col gap-1">{own.map((change) => <Change key={change.blockId} change={change} />)}</ul>
          </section>
        )
      })}
      <div className="flex items-center justify-between gap-2">
        {onUndo ? <Button variant="secondary" onClick={onUndo}><RotateCcw aria-hidden />Undo run</Button> : <span />}
        <Button disabled={write.pending} onClick={() => write.run(() => markChangesSeen(owner), onClose)}>
          <Check aria-hidden />
          Mark reviewed
        </Button>
      </div>
      {write.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{write.error}</p>}
    </div>
  )
}

function runLine(run: RunWire, zone: string): string {
  const at = clock(zoned(run.startedAt, zone).minute)
  if (run.status === "running") return `Scheduler running since ${at}`
  if (run.status === "failed" || run.status === "interrupted") return `Last run ${at} failed`
  return `Last run ${at}`
}

/**
 * "Scheduler moved N blocks · Review / Undo" (FR-034, call C17), and when a run has been recorded, when it was.
 * Undo is offered only to a caller that can do it.
 */
export function ChangesBanner({ changes, lastRun, owner, sheet, onUndo }: {
  changes: BlockChangeWire[]
  lastRun: RunWire | null
  owner: string | undefined
  sheet: boolean
  onUndo?: () => void
}) {
  const zone = useTimeZone()
  if (changes.length === 0 && !lastRun) return null
  const undo = lastRun?.status === "applied" ? onUndo : undefined
  return (
    <section aria-label="Scheduler" data-testid="changes-banner" className={cn("flex min-w-0 flex-wrap items-center gap-2 rounded-[var(--radius-lg)] bg-[var(--accent-soft)] px-3 py-2")}>
      <Sparkles size={15} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      <div className="min-w-0 flex-1">
        {changes.length > 0 && <p className="text-[12.5px] font-semibold text-[var(--text-primary)]">{changesTitle(changes)}</p>}
        {lastRun && <p className="text-[11.5px] text-[var(--text-secondary)]">{runLine(lastRun, zone)}</p>}
      </div>
      {changes.length > 0 && (
        <Anchored sheet={sheet} side="bottom" label="Changes since you last looked" trigger={<Button variant="secondary" size="sm" className="max-[700px]:!h-11">Review</Button>}>
          {(close) => <Review changes={changes} owner={owner} onUndo={undo} onClose={close} />}
        </Anchored>
      )}
      {undo && <Button variant="ghost" size="sm" onClick={undo} className="max-[700px]:!h-11"><RotateCcw aria-hidden />Undo</Button>}
    </section>
  )
}
