import type { CalendarSettingsWire, CalendarWire, LastRunWire, RecentChangeWire, RunWire } from "@/lib/calendar-api"

/* Contract-shaped calendar reads for the views' suites (contracts/calendar-api.md, "Reading"). */

const WORK: CalendarWire["schedules"][number] = {
  id: "work",
  name: "Work hours",
  timeZone: null,
  weekly: Object.fromEntries(["mon", "tue", "wed", "thu", "fri"].map((day) => [day, [["09:00", "17:30"]]])),
}

export function calendarFixture(patch: Partial<CalendarWire> = {}): CalendarWire {
  return {
    owner: "@operator",
    timeZone: "UTC",
    from: "2026-01-01T00:00:00.000Z",
    to: "2026-02-01T00:00:00.000Z",
    schedules: [WORK],
    overrides: [],
    busy: [],
    external: [],
    blocks: [],
    deadlines: [],
    unscheduled: [],
    atRisk: [],
    days: [],
    lastRun: null,
    sync: { connected: false, lastSyncAt: null, status: null, lastError: null },
    changedSinceSeen: [],
    nextRunAt: null,
    ...patch,
  }
}

const RAN = { trigger: "hourly", status: "applied", failReason: null, startedAt: "2026-03-06T11:02:00.000Z", endedAt: "2026-03-06T11:03:00.000Z" } as const

export const lastRun = (patch: Partial<LastRunWire> = {}): LastRunWire => ({ id: "run_1", ...RAN, changeCount: 0, ...patch })

export const run = (patch: Partial<RunWire> = {}): RunWire => ({
  id: "run_1", ...RAN, skipReason: null, employee: null, engine: "claude", model: "model-x", costUsd: 0.04, summary: "Planned the day.",
  changes: [], rejected: [], atRisk: [], ...patch,
})

/** An employee's move of a block, still as they left it. */
export const recentChange = (patch: Partial<RecentChangeWire> = {}): RecentChangeWire => ({
  id: "chg_1", at: "2026-03-06T10:40:00.000Z", actor: "employee:planner", source: "tool", entity: "block", entityId: "wb_1",
  todoId: "TSK-1", title: "Write the plan", reason: "You asked for the afternoon", undoable: true,
  before: { todoId: "TSK-1", start: "2026-03-06T08:00:00.000Z", end: "2026-03-06T09:00:00.000Z", source: "placer", pinned: false, doneMin: 0 },
  after: { todoId: "TSK-1", start: "2026-03-06T14:00:00.000Z", end: "2026-03-06T15:00:00.000Z", source: "person", pinned: true, doneMin: 0 },
  ...patch,
})

export const SETTINGS: CalendarSettingsWire = { owner: "@operator", enabled: true, timeZone: "UTC", defaultScheduleId: "work", configProblems: [], runsHeld: null }

/** The calendar's requests, answered for a suite that only needs the views to have something to read. */
export const calendarApiStub = async (importOriginal: () => Promise<unknown>) => ({
  ...(await importOriginal() as object),
  getCalendar: async () => calendarFixture(),
  getCalendarSettings: async () => SETTINGS,
})
