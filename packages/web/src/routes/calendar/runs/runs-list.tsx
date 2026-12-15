import type { RunWire } from "@/lib/calendar-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChevronRight } from "@/components/ui/icon"
import { whenText } from "../labels"
import { useToday, writeError } from "../use-calendar"
import { historyRows, outcomeText, runBadge, TRIGGER, type HistoryRow } from "./run-text"
import type { useRuns } from "./use-runs"

function RunRow({ run, onOpen }: { run: RunWire; onOpen: (id: string) => void }) {
  const at = useToday()
  const badge = runBadge(run)
  return (
    <button
      type="button"
      onClick={() => onOpen(run.id)}
      className="focus-outline flex min-h-11 w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2.5 py-1.5 text-left outline-none"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12.5px] font-semibold tabular-nums text-[var(--text-primary)]">
          {whenText(run.startedAt, at)}
          <Badge variant={badge.tone}>{badge.label}</Badge>
        </span>
        <span className="block text-[12px] text-[var(--text-secondary)]">{outcomeText(run, run.changes.length)} · {TRIGGER[run.trigger]}</span>
      </span>
      <ChevronRight size={14} aria-hidden className="flex-none text-[var(--text-secondary)]" />
    </button>
  )
}

function QuietRow({ row }: { row: Extract<HistoryRow, { kind: "quiet" }> }) {
  const at = useToday()
  const span = row.count === 1 ? whenText(row.to, at) : `${whenText(row.from, at)} to ${whenText(row.to, at)}`
  return (
    <p className="px-2.5 py-1 text-[12px] tabular-nums text-[var(--text-secondary)]">
      {row.count === 1 ? "Checked, nothing had changed" : `Checked ${row.count} times, nothing had changed`} · {span}
    </p>
  )
}

/** What the scheduler has done, newest first. */
export function RunsList({ read, onOpen }: { read: ReturnType<typeof useRuns>; onOpen: (id: string) => void }) {
  if (read.isError && !read.data) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-[13px] text-[var(--text-primary)]">
        <p>Couldn&apos;t load the runs. {writeError(read.error)}</p>
        <Button variant="secondary" onClick={() => void read.refetch()}>Try again</Button>
      </div>
    )
  }
  if (!read.data) return <p role="status" className="text-[13px] text-[var(--text-secondary)]">Loading the runs…</p>
  if (read.data.length === 0) return <p className="text-[13px] text-[var(--text-secondary)]">The scheduler has not run yet. Its runs are listed here, with what each one changed.</p>
  return (
    <ul className="flex flex-col gap-1" data-testid="runs-list">
      {historyRows(read.data).map((row) => (
        <li key={row.kind === "run" ? row.run.id : row.id}>
          {row.kind === "run" ? <RunRow run={row.run} onOpen={onOpen} /> : <QuietRow row={row} />}
        </li>
      ))}
    </ul>
  )
}
