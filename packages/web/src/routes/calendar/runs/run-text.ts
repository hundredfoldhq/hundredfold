import type { RunRiskWire, LastRunWire, RunChangeWire, RunSkipWire, RunStatusWire, RunTriggerWire, RunWire, StartRunWire, UndoItemWire } from "@/lib/calendar-api"
import type { Badge } from "@/components/ui/badge"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { riskLine, startsAt, whenText, type Clock } from "../labels"
import { clock, zoned } from "../time"

/* The scheduler's words: what its line says, how a run went, and why one was not started. */

type BadgeTone = NonNullable<React.ComponentProps<typeof Badge>["variant"]>

export const countOf = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`

export const TRIGGER: Record<RunTriggerWire, string> = {
  hourly: "The hourly check",
  time_off: "Days off changed",
  busy: "Blocked time changed",
  override: "A day's hours or a Block time changed",
  sync: "Google Calendar changed",
  edit: "A Todo or schedule changed",
  manual: "Run now",
  hook: "A board hook",
}

const SKIPPED: Record<RunSkipWire, string> = {
  // Also a calendar with nothing on it to plan, which may never have run.
  unchanged: "Nothing new to plan",
  daily_cap: "The day's runs were used up",
  monthly_cost_cap: "The spending limit was reached",
  concurrency: "Too many runs were going at once",
  engine_unavailable: "Its engine could not be used",
  disabled: "The calendar was off",
  config_problem: "The config file had a problem",
  unpriced_model: "The model's price is not known",
}

/**
 * A skipped run's summary is its own reason, in words, when it has one: the gateway files a board member's allowance under the
 * nearest skip reason and says the real one here ("this member's limit is $0"), so that the reason named is the reason.
 */
const skipWords = (run: { summary?: string | null }): string | null => run.summary || null

const FAILED = {
  deadline: "Stopped at its deadline",
  no_submit: "Ended without a plan",
  session_error: "Its session failed",
  tools_missing: "Its tools did not attach",
} as const

type Outcome = Pick<RunWire, "status" | "failReason"> & { skipReason?: RunSkipWire | null; summary?: string | null }

const OUTCOME: Record<RunStatusWire, (run: Outcome, changes: number) => string> = {
  applied: (_run, changes) => (changes === 0 ? "No changes" : countOf(changes, "change")),
  undone: () => "What it changed was put back",
  running: () => "Planning now",
  interrupted: () => "The gateway restarted during it",
  refused: () => "Its session could not be started",
  failed: ({ failReason }) => (failReason ? FAILED[failReason] : "Failed"),
  skipped: (run) => skipWords(run) ?? (run.skipReason ? SKIPPED[run.skipReason] : "Skipped"),
}

/** How a run went, in a few words. `changes` is how many of its changes the reader may see. */
export const outcomeText = (run: Outcome, changes: number): string => OUTCOME[run.status](run, changes)

const BADGE: Record<RunStatusWire, { label: string; tone: BadgeTone }> = {
  applied: { label: "Applied", tone: "success" },
  undone: { label: "Undone", tone: "default" },
  running: { label: "Running", tone: "default" },
  interrupted: { label: "Interrupted", tone: "warning" },
  refused: { label: "Not started", tone: "destructive" },
  failed: { label: "Failed", tone: "destructive" },
  skipped: { label: "Skipped", tone: "default" },
}

export const runBadge = (run: Outcome): { label: string; tone: BadgeTone } =>
  (run.status === "failed" && run.failReason === "deadline" ? { label: "Stopped", tone: "destructive" } : BADGE[run.status])

/* ── The scheduler's line ───────────────────────────────────────────────────── */

export interface SchedulerState {
  label: string
  tone: BadgeTone
  line: string
  /** Something a person should see to, so the whole bar takes the warning colour. */
  warn: boolean
  /** It does not run until somebody puts something right. */
  held: boolean
}

export interface SchedulerFacts {
  lastRun: LastRunWire | null
  nextRunAt: string | null
  configProblems: readonly string[]
  runsHeld: string | null
}

/** What holds it, in a few words; its file first, since that is the owner's own to put right. */
function holdOf({ configProblems, runsHeld }: SchedulerFacts): string | null {
  if (configProblems.length > 0) return "Its config file has a problem"
  return runsHeld ? "Its model's price is not known" : null
}

/** Held, running, or how the last run went and when the next one is. */
export function schedulerState(facts: SchedulerFacts, at: Clock): SchedulerState {
  const { lastRun, nextRunAt } = facts
  if (lastRun?.status === "running") {
    return { label: "Running", tone: "default", line: `Started ${whenText(lastRun.startedAt, at)}`, warn: false, held: false }
  }
  const last = lastRun && `Last run ${whenText(lastRun.startedAt, at)} · ${outcomeText(lastRun, lastRun.changeCount)}`
  const hold = holdOf(facts)
  if (hold) {
    return { label: "On hold", tone: "destructive", line: [hold, last].filter(Boolean).join(" · "), warn: true, held: true }
  }
  const next = nextRunAt ? `next\u00a0~${whenText(nextRunAt, at)}` : "no run scheduled"
  if (!lastRun) return { label: "Not run yet", tone: "default", line: next[0]!.toUpperCase() + next.slice(1), warn: false, held: false }
  const { label, tone } = lastRun.status === "applied" ? { label: "Up to date", tone: "success" as const } : runBadge(lastRun)
  return { label, tone, line: `${last} · ${next}`, warn: tone === "destructive", held: false }
}

/* ── Run now ────────────────────────────────────────────────────────────────── */

export const ALREADY_RUNNING = "A run is already going, so another was not started."

const NOT_STARTED: Record<RunSkipWire | "runs_off", string> = {
  runs_off: "Not started: AI runs are switched off for this calendar. Turn them on under Settings → Calendar → Scheduler.",
  unchanged: "Not started: there is nothing new to plan.",
  daily_cap: "Not started: this calendar has used its runs for today. The count starts again at midnight.",
  monthly_cost_cap: "Not started: the scheduler's spending limit has been reached.",
  // The gateway owes it a run in this case, so it says so.
  concurrency: "Waiting: other calendars are using every run allowed at once. This one starts shortly after one of them finishes.",
  engine_unavailable: "Not started: the engine it runs on is not available right now.",
  disabled: "Not started: the scheduler is off for this calendar.",
  config_problem: "Not started: the config file has a problem.",
  unpriced_model: "Not started: the price of the model is not known, so the monthly limit can't be applied to it.",
}

const ON_HOLD: ReadonlySet<string> = new Set([NOT_STARTED.config_problem, NOT_STARTED.unpriced_model])

/** Run now's answer beside the line that already says what holds the scheduler: the reason is not said twice. */
export const answerBeside = (answer: string | null, held: boolean): string | null =>
  (held && answer !== null && ON_HOLD.has(answer) ? "Not started: it is on hold until this is put right." : answer)

/** What Run now has to say for itself; null when a run started, which the line then shows. */
export function startedText(result: StartRunWire): string | null {
  if ("skipped" in result) return result.why ? `Not started: ${result.why}` : NOT_STARTED[result.skipped]
  return "followUp" in result ? "A run was already going. Another follows when it finishes." : null
}

/* ── What a run did ─────────────────────────────────────────────────────────── */

const estimate = (image: { estimateMin: number | null; estimateKind: string | null } | null): string =>
  (!image?.estimateMin ? "None" : `${image.estimateKind === "confirmed" ? "" : "~"}${formatMinutes(image.estimateMin)}`)

/** A change as where it was and where it went; either may be missing. */
export function changeSpan(change: RunChangeWire, zone: string): { from?: string; to: string } {
  if (change.op === "estimate") return { from: `Estimate ${estimate(change.before).toLowerCase()}`, to: estimate(change.after) }
  const [from, to] = [change.before, change.after].map((span) => (span ? startsAt(span.start, zone) : undefined))
  return { from, to: change.op === "remove" ? "Removed" : to ?? "" }
}

/** What undoing one change does, with where it goes back to when the run's record says. */
export function undoText(item: UndoItemWire, changes: readonly RunChangeWire[], zone: string): string {
  const change = changes.find((other) => other.op === item.op && other.todoId === item.todoId && other.blockId === item.blockId)
  if (item.op === "place") return "Taken off the calendar"
  if (item.op === "estimate") return change?.op === "estimate" ? `Estimate back to ${estimate(change.before).toLowerCase()}` : "Estimate put back"
  const before = change && change.op !== "estimate" ? change.before : null
  return before ? `Back to ${startsAt(before.start, zone)}` : "Back where it was"
}

const ASKED: Record<UndoItemWire["op"], string> = { place: "Place it", move: "Move it", remove: "Remove it", estimate: "Change its estimate" }
export const askedText = (op: UndoItemWire["op"]): string => ASKED[op]

export function leftText(item: RunRiskWire, zone: string): string {
  const { state, detail } = riskLine(item, zone, zone)
  return detail ? `${state} · ${detail}` : state
}

const costText = (usd: number): string => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`)

/** `11:02 – 11:03 · claude · some-model · $0.04` */
export function ranText(run: RunWire, at: Clock): string {
  const ended = run.endedAt && run.status !== "skipped" ? ` – ${clock(zoned(run.endedAt, at.zone).minute)}` : ""
  return [
    `${whenText(run.startedAt, at)}${ended}`, run.employee, run.engine, run.model, run.costUsd === null ? null : costText(run.costUsd),
  ].filter(Boolean).join(" · ")
}

/* ── The history ────────────────────────────────────────────────────────────── */

export type HistoryRow =
  | { kind: "run"; run: RunWire }
  /** Checks in a row that started nothing for the same reason: the hour ticks whether or not a run can come of it. */
  | { kind: "skips"; id: string; reason: RunSkipWire; words: string | null; count: number; from: string; to: string }

const skipRow = (run: RunWire, reason: RunSkipWire): HistoryRow =>
  ({ kind: "skips", id: run.id, reason, words: skipWords(run), count: 1, from: run.startedAt, to: run.startedAt })

/** The runs, newest first, with a stretch of skips for one reason as one row. */
export function historyRows(runs: readonly RunWire[]): HistoryRow[] {
  const rows: HistoryRow[] = []
  for (const run of runs) {
    const last = rows[rows.length - 1]
    const reason = run.status === "skipped" ? run.skipReason : null
    if (!reason) rows.push({ kind: "run", run })
    else if (last?.kind === "skips" && last.reason === reason && last.words === skipWords(run)) Object.assign(last, { count: last.count + 1, from: run.startedAt })
    else rows.push(skipRow(run, reason))
  }
  return rows
}

/** `Nothing new to plan`, and how many checks in a row said so. */
export const skipText = (reason: RunSkipWire, count: number, words: string | null = null): string => {
  const said = words ?? SKIPPED[reason]
  return count === 1 ? said : `${said} (${count} checks)`
}

/** Undo takes back the last applied run, and not under one that is planning on it. */
export function undoableRun(runs: readonly RunWire[]): string | null {
  if (runs.some((run) => run.status === "running")) return null
  return runs.find((run) => run.status === "applied")?.id ?? null
}
