import type { SeriesWire } from "@/lib/calendar-api"

/** A must-do weekly series with a done, an open overdue, and a newer open occurrence. */
export function seriesFixture(patch: Partial<SeriesWire> = {}): SeriesWire {
  return {
    id: "ser_1", owner: "@operator", board: "ops", parentId: null, template: { title: "Weekly review", estimateMin: 60 },
    rule: { freq: "weekly", interval: 1, days: ["fri"] }, fixedTime: null, kind: "must_do", stackLimit: 5, leadMin: 720,
    startsOn: "2026-02-06", endsOn: null, paused: false, openCount: 2, overdueCount: 2, atRisk: null, problem: null, private: false, nextPeriod: "2026-03-13",
    occurrences: [
      { seriesId: "ser_1", periodStart: "2026-02-20", todoId: "TSK-10", dueAt: "2026-02-27T00:00:00.000Z", outcome: "done", closedAt: "2026-02-22T10:00:00.000Z", status: "done" },
      { seriesId: "ser_1", periodStart: "2026-02-27", todoId: "TSK-11", dueAt: "2026-03-06T00:00:00.000Z", outcome: null, closedAt: null, status: "backlog" },
      { seriesId: "ser_1", periodStart: "2026-03-06", todoId: "TSK-12", dueAt: "2026-03-13T00:00:00.000Z", outcome: null, closedAt: null, status: "backlog" },
    ],
    version: 3,
    ...patch,
  }
}
