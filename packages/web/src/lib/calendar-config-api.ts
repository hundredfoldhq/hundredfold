import { ApiError, get } from "./api"
import { authFetch } from "./auth"

/* The scheduler config file (specs/013-todo-calendar/contracts/config-file.md): the whole text for the editor, and
 * its settings one at a time for the form. Both write the same file, and both name the version they were made from. */

export interface PlanSettings {
  employee: string | null
  engine: string | null
  model: string | null
  effort: string | null
  defaultEstimateMin: number
  defaultMinChunkMin: number
  bufferBeforeMeetingMin: number
  bufferAfterMeetingMin: number
  bufferBetweenBlocksMin: number
  breakAfterMin: number | null
  breakMin: number | null
  freezeWindowMin: number
  horizonDays: number
  warnMarginDays: { soft: number; hard: number }
  stackLimit: number
  autoScheduleNewPersonalTodos: boolean
  runs: { enabled: boolean; hourly: boolean }
  dayLoadWarnPercent: number
  notify: { blockStart: boolean; leadMin: number; dailyPlan: boolean }
}

/** The settings a change names; a nested one may name only the keys it changes. */
export type PlanChange = {
  [Key in keyof PlanSettings]?: PlanSettings[Key] extends Record<string, unknown> ? Partial<PlanSettings[Key]> : PlanSettings[Key]
}

export interface ConfigIssueWire {
  message: string
  key: string | null
  /** The line of the file, from 1. */
  line: number | null
}

/**
 * What has been used of a limit. `limit: null` is **no limit** (only the monthly cost can be): it is not 0, which stops every run,
 * and not a full bar, so a reader that divides by it checks for null first.
 */
export interface CapWire { used: number; limit: number | null }

/** What one person has cost this month: their scheduler runs and their own employees' chats. The operator is sent everyone's, anyone else their own. */
export interface SpendWire {
  owner: string
  name: string
  runs: number
  /** Runs and chats together. */
  costUsd: number
  /** The runs' part of it, and the chats'. Absent from a gateway that did not count chats. */
  runsCostUsd?: number
  chatsCostUsd?: number
  /** Chats begun as one of their own employees', that took a turn this month. */
  chats?: number
  /** Started runs whose cost cannot be told, which the cost above leaves out. */
  costUnknownRuns: number
}

export interface CalendarConfigWire {
  owner: string
  text: string
  version: string
  problems: string[]
  issues: ConfigIssueWire[]
  /** Worth telling, and no fault of the file's: an engine that is not installed. */
  warnings: string[]
  /** What the calendar works with now: the last good values while the file has problems. */
  settings: PlanSettings
  caps: { runsPerDay: CapWire; monthlyUsd: CapWire }
  /** This month's cost for each person: everyone's for the operator, one's own otherwise. */
  spend: SpendWire[]
  /** Where the settings are kept, and who may change them. */
  file: string
  may: { changeSettings: boolean; changeLimits: boolean }
  /** Why this calendar's runs wait although its file is sound; absent from a gateway that does not hold them for this. */
  runsHeld?: string | null
  /** What users' files may name. The operator's alone to see. */
  allowed?: { engines: string[]; models: string[]; employees: string[] }
}

/** The gateway refused a file because of what it says. Nothing was written. */
export class ConfigProblemsError extends Error {
  constructor(readonly issues: ConfigIssueWire[]) {
    super(issues.map((issue) => issue.message).join(". "))
    this.name = "ConfigProblemsError"
  }
}

const CONFIG = "/api/calendar/config"

async function write(method: "PUT" | "PATCH", body: object): Promise<{ version: string; problems: string[] }> {
  const res = await authFetch(CONFIG, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const reply = await res.json().catch(() => ({})) as { version: string; problems: string[]; issues?: ConfigIssueWire[]; error?: string; code?: string }
  if (res.ok) return reply
  if (reply.issues) throw new ConfigProblemsError(reply.issues)
  throw new ApiError(res.status, reply.error ?? `API error: ${res.status}`, reply.code)
}

export const getCalendarConfig = () => get<CalendarConfigWire>(CONFIG)
export const putCalendarConfig = (text: string, expectedVersion: string) => write("PUT", { text, expectedVersion })
export const patchCalendarConfig = (set: PlanChange, expectedVersion: string) => write("PATCH", { set, expectedVersion })
