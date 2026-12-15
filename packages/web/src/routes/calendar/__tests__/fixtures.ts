import type { CalendarSettingsWire, CalendarWire } from "@/lib/calendar-api"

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
    ...patch,
  }
}

export const SETTINGS: CalendarSettingsWire = { owner: "@operator", enabled: true, timeZone: "UTC", defaultScheduleId: "work" }

/** The calendar's requests, answered for a suite that only needs the views to have something to read. */
export const calendarApiStub = async (importOriginal: () => Promise<unknown>) => ({
  ...(await importOriginal() as object),
  getCalendar: async () => calendarFixture(),
  getCalendarSettings: async () => SETTINGS,
})
