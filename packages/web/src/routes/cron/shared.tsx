import { Check, Minus, X } from "@/components/ui/icon"
import type { Employee } from "@/lib/api"
import { ToggleSwitch as UiToggleSwitch } from "@/components/ui/toggle-switch"

/* design-cron §2 — shared grammar for the Cron list + detail: the wire types
 * the gateway's read tier actually returns (compact by design — prompt/env are
 * deliberately scrubbed server-side, and a run carries only keys the runner
 * writes), the last-run outcome glyph, and the settings-idiom
 * ToggleSwitch. */

export interface CronRunWire {
  timestamp?: string | number
  sessionKey?: string
  sessionId?: string
  status?: string
  durationMs?: number
  /** Set on a run made late for a scheduled time that passed without one (`runIfMissed`). */
  catchUp?: {
    /** The newest time it made up, as an ISO instant. */
    scheduledFor: string
    /** How many scheduled times had passed, this one among them. */
    missed: number
  }
}

export interface CronJobWire {
  id: string
  name: string
  schedule: string
  enabled: boolean
  employee?: string | null
  engine?: string | null
  timezone?: string | null
  /** A built-in gateway action the job runs instead of a prompt. */
  action?: string | null
  /** `false` keeps no Todo for the job's runs; absent, it keeps one as every job always has. */
  todo?: boolean
  /** Run late when a scheduled time is missed; absent, off. */
  runIfMissed?: boolean
  /** With `runIfMissed`: every missed time is run, one at a time, rather than the newest alone. */
  runEveryMissed?: boolean
  /** With `runIfMissed`: missed times older than this are skipped; absent, 31. */
  missedMaxAgeDays?: number
  /** Why one of the job's settings cannot be used (written by hand to something it does not take). */
  problem?: string
  lastRun?: CronRunWire | null
  [key: string]: unknown
}

export function runTimestamp(run: CronRunWire | null | undefined): string | number | null {
  if (!run) return null
  return run.timestamp ?? null
}

export function runDurationMs(run: CronRunWire | null | undefined): number | null {
  if (!run) return null
  return run.durationMs ?? null
}

export type RunOutcome = "ok" | "error" | "none"

export function runOutcome(run: CronRunWire | null | undefined): RunOutcome {
  switch (run?.status) {
    case "success":
      return "ok"
    case "error":
      return "error"
    default:
      return "none" // never ran
  }
}

/** What the last-run glyph says in words, for a job (its last fire). */
export const LAST_RUN_LABEL: Record<RunOutcome, string> = {
  ok: "Last run succeeded",
  error: "Last run failed",
  none: "Never run",
}

/** The 24px last-run outcome circle (Todos StatusCircle grammar): ✓ success,
 *  ✕ error, quiet dash otherwise. Its colour is never the only carrier: it is an
 *  image named in words (`label`, the job's last run by default). */
export function RunGlyph({ outcome, size = 24, label = LAST_RUN_LABEL[outcome] }: { outcome: RunOutcome; size?: number; label?: string }) {
  const palette: Record<RunOutcome, { bg: string; fg: string }> = {
    ok: { bg: "var(--success-soft)", fg: "var(--success-soft-foreground)" },
    error: { bg: "var(--danger-soft)", fg: "var(--danger-soft-foreground)" },
    none: { bg: "var(--fill-tertiary)", fg: "var(--text-tertiary)" },
  }
  const { bg, fg } = palette[outcome]
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="grid flex-none place-items-center rounded-full"
      style={{ width: size, height: size, background: bg, color: fg }}
    >
      {outcome === "ok" && <Check size={size * 0.5} aria-hidden />}
      {outcome === "error" && <X size={size * 0.46} aria-hidden />}
      {outcome === "none" && <Minus size={size * 0.42} aria-hidden />}
    </span>
  )
}

/** The settings-page switch idiom — the one enable/disable interaction. */
export function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  // The row it sits in is 24px of switch tall and has never given it more.
  return (
    <UiToggleSwitch
      checked={checked}
      onChange={onChange}
      label={label}
      onClick={(e) => e.stopPropagation()}
      targetClassName="min-h-[24px] min-w-[44px] justify-center"
    />
  )
}

/** What a built-in action is called where a job would name its employee. */
export function actionLabel(action: string): string {
  return action === "board-walk" ? "Board walk (built in)" : `${action} (built in)`
}

export function displayNameOf(name: string | null | undefined, byName: Map<string, Employee>): string {
  if (!name) return "Unassigned"
  return byName.get(name)?.displayName || name
}

/** Group jobs by employee: largest groups first, Unassigned always last.
 *  Pure — unit-tested. */
export function groupJobsByEmployee(jobs: CronJobWire[]): { employee: string | null; jobs: CronJobWire[] }[] {
  const map = new Map<string | null, CronJobWire[]>()
  for (const job of jobs) {
    const key = job.employee || null
    const list = map.get(key)
    if (list) list.push(job)
    else map.set(key, [job])
  }
  return Array.from(map.entries())
    .map(([employee, list]) => ({ employee, jobs: list }))
    .sort((a, b) => {
      if (a.employee === null) return 1
      if (b.employee === null) return -1
      return b.jobs.length - a.jobs.length || a.employee.localeCompare(b.employee)
    })
}

export type CronFilter = "all" | "enabled" | "disabled"

export function filterJobs(jobs: CronJobWire[], filter: CronFilter): CronJobWire[] {
  if (filter === "enabled") return jobs.filter((j) => j.enabled)
  if (filter === "disabled") return jobs.filter((j) => !j.enabled)
  return jobs
}
