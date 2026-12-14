import type { Employee, WorkItemRunHandoffWire, WorkItemRunOutcomeWire, WorkItemRunWire } from "@/lib/api"
import { displayNameOf, formatRelativeTime } from "../util"
import { SessionChip, useSessionDirectory } from "./session-ref"

/* An attempt read back as one card in Activity: who worked on it, its session,
 * how it ended, and the handoff a reviewer reads under that. It never numbers
 * attempts ("Run 2"). An OPEN attempt reads as in flight ("is working on this",
 * Running) because it has reported no outcome and the feed must not invent one.
 * Nothing here is editable: a run is a record of what happened, not a property. */

const OUTCOME_LABEL: Record<WorkItemRunOutcomeWire, string> = {
  completed: "Completed",
  blocked: "Blocked",
  crashed: "Failed",
  timed_out: "Timed out",
  abandoned: "Abandoned",
  rate_limited: "Rate limited",
}

/** The disc takes a colour only as the honest state it presents: green for an
 *  attempt that finished, red for one that died, neutral for one let go, and
 *  yellow for one the provider turned away — a wait, not a fault. */
const OUTCOME_TINT: Record<WorkItemRunOutcomeWire, string> = {
  completed: "var(--system-green)",
  blocked: "var(--system-orange)",
  crashed: "var(--system-red)",
  timed_out: "var(--system-orange)",
  abandoned: "var(--text-quaternary)",
  rate_limited: "var(--system-yellow)",
}

const NOTE_FIELDS: Array<{ key: "verification" | "retryNotes" | "residualRisk"; label: string }> = [
  { key: "verification", label: "Verified" },
  { key: "retryNotes", label: "Retry notes" },
  { key: "residualRisk", label: "Residual risk" },
]

/** Who worked the attempt, by its session: the employee the gateway's directory names, else "A session". */
function useRunWorker(run: WorkItemRunWire, byName: Map<string, Employee>): string {
  const directory = useSessionDirectory()
  const employee = directory?.[run.sessionId]?.employee
  return employee ? displayNameOf(employee, byName) : "A session"
}

/** A run's state as a pill: the outcome's own colour behind a dot, the word in body text so it stays legible. */
function StatusPill({ label, tint, live }: { label: string; tint: string; live?: boolean }) {
  return (
    <span
      className="inline-flex flex-none items-center gap-1.5 rounded-full px-2 py-px text-[11.5px] font-semibold text-[var(--text-primary)]"
      style={{ background: `color-mix(in oklab, ${tint} 16%, transparent)` }}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${live ? "animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" : ""}`} style={{ background: tint }} />
      {label}
    </span>
  )
}

/** An open attempt has no outcome to name: it is running. */
function pillOf(run: WorkItemRunWire, detached: boolean): { label: string; tint: string; live?: boolean } {
  if (run.outcome === null || run.endedAt === null) return { label: "Running", tint: "var(--system-blue)", live: true }
  return { label: detached ? "Detached" : OUTCOME_LABEL[run.outcome], tint: OUTCOME_TINT[run.outcome] }
}

/** One attempt, at the moment it settled, or at its start while it is still in flight. */
export function RunCard({ run, byName }: { run: WorkItemRunWire; byName: Map<string, Employee> }) {
  const who = useRunWorker(run, byName)
  const open = run.outcome === null || run.endedAt === null
  // A detach closes the run `abandoned` with the error `detached`: the operator's own choice, not a failure.
  const detached = run.outcome === "abandoned" && run.error === "detached"
  const pill = pillOf(run, detached)
  const at = run.endedAt ?? run.startedAt
  return (
    <article data-testid={`run-${run.id}`} className="my-1.5 rounded-[var(--radius-md)] border border-[var(--separator)] px-3 py-2.5 text-[12.5px] leading-[1.5]">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span className="min-w-0 break-words font-semibold text-[var(--text-primary)]">{who} {open ? "is working" : "worked"} on this</span>
        <SessionChip sessionId={run.sessionId} byName={byName} />
        <StatusPill {...pill} />
        <time dateTime={at} className="ml-auto flex-none text-[var(--text-tertiary)]">{formatRelativeTime(at)}</time>
      </header>
      <RunHandoff id={run.id} handoff={open ? {} : run.handoff} summary={run.summary} error={open || detached ? null : run.error} />
    </article>
  )
}

function RunHandoff({
  id,
  handoff,
  summary,
  error,
}: {
  id: string
  handoff: WorkItemRunHandoffWire
  summary: string | null
  error: string | null
}) {
  const files = handoff.changedFiles ?? []
  const notes = NOTE_FIELDS.filter((field) => handoff[field.key])
  if (!summary && !error && files.length === 0 && notes.length === 0) return null
  return (
    <dl data-testid={`run-handoff-${id}`} className="m-0 mt-2 border-t border-[var(--separator)] pt-1.5">
      {summary && <HandoffField label="Summary">{summary}</HandoffField>}
      {error && (
        <HandoffField label="Error">
          <span className="text-[var(--system-red)]">{error}</span>
        </HandoffField>
      )}
      {files.length > 0 && (
        <HandoffField label="Changed">
          <span className="flex min-w-0 flex-col">
            {files.map((file) => (
              <span
                key={file}
                title={file}
                className="break-all text-[11.5px] text-[var(--text-tertiary)]"
                style={{ fontFamily: "var(--font-code)" }}
              >
                {file}
              </span>
            ))}
          </span>
        </HandoffField>
      )}
      {notes.map((field) => (
        <HandoffField key={field.key} label={field.label}>
          {handoff[field.key]}
        </HandoffField>
      ))}
    </dl>
  )
}

function HandoffField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-2.5 py-[1px]">
      <dt className="w-[84px] flex-none text-[var(--text-tertiary)]">{label}</dt>
      <dd className="m-0 min-w-0 flex-1 break-words text-[var(--text-secondary)]">{children}</dd>
    </div>
  )
}
