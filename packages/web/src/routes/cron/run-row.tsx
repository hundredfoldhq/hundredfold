import { Link } from "react-router-dom"
import { formatDuration, formatRunTime, formatZonedRunTime } from "@/lib/cron-utils"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { RunGlyph, runDurationMs, runOutcome, runTimestamp, type CronRunWire, type RunOutcome } from "./shared"

/* design-cron §2.4 — one fire of a job in the run history: the outcome glyph,
 * when it ran, the word for anything other than a plain success, how long it
 * took, and for a catch-up the scheduled time it made up. */

const RUN_STATUS_WORD: Record<string, string> = { error: "error" }
const RUN_LABEL: Record<RunOutcome, string> = { ok: "Run succeeded", error: "Run failed", none: "No result recorded" }

// Rows in the history well: 48px, divided by a hairline, not spaced apart.
const RUN_ROW_CLASS = "flex min-h-[48px] items-center gap-3 border-t border-[var(--separator)] py-2 pl-4 pr-4 first:border-t-0"
const RUN_ROW_LINK_CLASS = `${RUN_ROW_CLASS} transition-colors duration-150 ease-[var(--ease-smooth)] hover:bg-surface-tertiary focus-visible:bg-surface-tertiary focus-visible:outline-none`

function catchUpText(catchUp: NonNullable<CronRunWire["catchUp"]>, now: Date, timezone?: string | null): string {
  const missed = catchUp.missed > 1 ? ` (${catchUp.missed} missed)` : ""
  return `Catch-up for ${formatZonedRunTime(catchUp.scheduledFor, now, timezone)}${missed}`
}

export function RunRow({ run, now, timezone }: { run: CronRunWire; now: Date; timezone?: string | null }) {
  const outcome = runOutcome(run)
  const ts = runTimestamp(run)
  const dur = runDurationMs(run)
  const word = run.status ? RUN_STATUS_WORD[run.status] : undefined
  const columns = (
    <>
      <RunGlyph outcome={outcome} size={24} label={RUN_LABEL[outcome]} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[length:var(--text-footnote)] text-[var(--text-primary)]">
          {ts != null ? formatRunTime(ts, now) : "—"}
        </span>
        {/* Wraps and is never cut: on a phone the time it was for is the point of the line. */}
        {run.catchUp && (
          <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
            {catchUpText(run.catchUp, now, timezone)}
          </span>
        )}
      </span>
      {word && <span className={`flex-none text-[length:var(--text-caption1)] ${outcome === "error" ? "text-[var(--danger-soft-foreground)]" : "text-[var(--text-tertiary)]"}`}>{word}</span>}
      <span className="min-w-[52px] flex-none text-right text-[length:var(--text-caption1)] tabular-nums text-[var(--text-tertiary)]">
        {dur != null ? formatDuration(dur) : "—"}
      </span>
    </>
  )
  // An errored fire that never spawned a session, or history written before the
  // field existed, stays inert: a hover fill on a row that goes nowhere is a
  // false affordance.
  if (!run.sessionId) return <div className={RUN_ROW_CLASS}>{columns}</div>
  return <Link to={sessionPath(run.sessionId)} className={RUN_ROW_LINK_CLASS}>{columns}</Link>
}
