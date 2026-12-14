import type { Employee, WorkItemRunHandoffWire, WorkItemRunOutcomeWire, WorkItemRunWire } from "@/lib/api"
import { displayNameOf, formatRelativeTime } from "../util"
import { useSessionDirectory } from "./session-ref"

/* An attempt read back as ONE line in Activity, the Todo's history: who worked
 * on it and how it ended ("Mason worked on this · Completed"), with the handoff
 * a reviewer reads under it. It borrows the whisper's line grammar so an attempt
 * sorts in beside the field changes instead of arriving as a table of its own,
 * and it never numbers attempts ("Run 2"). An OPEN attempt reads as in flight
 * ("is working on this · Running", the pulsing dot) because it has reported no
 * outcome and the history must not invent one. Nothing here is editable: a run
 * is a record of what happened, not a property. */

const OUTCOME_LABEL: Record<WorkItemRunOutcomeWire, string> = {
  completed: "Completed",
  blocked: "Blocked",
  crashed: "Crashed",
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

/** One attempt, at the moment it settled, or at its start while it is still in flight. */
export function RunEntryLine({ run, byName }: { run: WorkItemRunWire; byName: Map<string, Employee> }) {
  const who = useRunWorker(run, byName)
  if (run.outcome === null || run.endedAt === null) {
    return (
      <div data-testid={`run-${run.id}`}>
        <RunLine
          at={run.startedAt}
          disc={<span className="size-1.5 rounded-full bg-[var(--system-blue)] animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />}
        >
          <span className="font-semibold text-[var(--text-secondary)]">{who} is working on this</span>
          {" · "}
          <span className="font-semibold text-[var(--system-blue)]">Running</span>
        </RunLine>
        {run.summary && <RunHandoff id={run.id} handoff={{}} summary={run.summary} error={null} />}
      </div>
    )
  }
  // A detach closes the run `abandoned` with the error `detached`: the operator's own choice, not a failure.
  const detachedRun = run.outcome === "abandoned" && run.error === "detached"
  return (
    <div data-testid={`run-${run.id}`}>
      <RunLine at={run.endedAt} disc={<span className="size-1.5 rounded-full" style={{ background: OUTCOME_TINT[run.outcome] }} />}>
        <span className="font-semibold text-[var(--text-secondary)]">{who} worked on this</span>
        {` · ${detachedRun ? "Detached" : OUTCOME_LABEL[run.outcome]}`}
      </RunLine>
      <RunHandoff id={run.id} handoff={run.handoff} summary={run.summary} error={detachedRun ? null : run.error} />
    </div>
  )
}

/** The shared line: icon gutter, one truncating sentence, trailing relative
 *  time — the same anatomy WhisperLine uses, so the two interleave cleanly. */
function RunLine({
  at,
  disc,
  children,
}: {
  at: string
  disc: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex items-center gap-2 py-[7px] text-[12.5px] text-[var(--text-tertiary)]">
      <span className="mr-1.5 grid w-4 flex-none place-items-center" aria-hidden>
        {disc}
      </span>
      <span className="min-w-0 truncate">{children}</span>
      <span className="flex-none text-[var(--text-quaternary)]">· {formatRelativeTime(at)}</span>
    </div>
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
    <dl data-testid={`run-handoff-${id}`} className="mb-1 pl-[30px] text-[12.5px] leading-[1.45]">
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
                className="truncate text-[11.5px] text-[var(--text-tertiary)]"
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
      <dt className="w-[76px] flex-none text-[var(--text-quaternary)]">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-[var(--text-secondary)]">{children}</dd>
    </div>
  )
}
