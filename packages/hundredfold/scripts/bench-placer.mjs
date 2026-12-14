/**
 * Times the placer on the spec's performance case: repair under 50 ms for 200
 * auto-scheduled Todos over a 14-day horizon.
 *
 *   pnpm --filter hundredfold build && node packages/hundredfold/scripts/bench-placer.mjs
 */

import { performance } from "node:perf_hooks"

// Loaded from the build output at run time, so the root scripts typecheck does not need a build first.
const { place } = await import(new URL("../dist/src/calendar/placer/place.js", import.meta.url).href)

const START = Date.parse("2027-03-22T00:00:00.000Z")
const instant = (day, minute) => new Date(START + (day * 1440 + minute) * 60_000).toISOString()
const NOW = instant(0, 8 * 60)
const WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

const schedule = (id, name, days, from, to) => ({
  id,
  name,
  timeZone: null,
  weekly: Object.fromEntries(days.map((day) => [day, [[from, to]]])),
})

function meeting(index) {
  const day = index % 14
  const start = 9 * 60 + ((index * 135) % (8 * 60))
  const span = { start: instant(day, start), end: instant(day, start + 30) }
  return { id: `m${index}`, ...span, allDay: false, busy: true, ignored: false, bufferBeforeMin: null, bufferAfterMin: null }
}

/** A spread of sizes, deadlines and rules; `scale` sizes the estimates. */
function todo(index, scale) {
  const deadline =
    index % 5 < 3 ? { due: { at: instant(index % 20, 17 * 60) }, kind: index % 10 < 2 ? "hard" : "soft" } : null
  return {
    id: `t${index}`,
    closed: false,
    autoSchedule: true,
    priority: index % 4,
    createdAt: instant(-30, index),
    estimateMin: scale * (1 + (index % 4)),
    estimateKind: "confirmed",
    progressMin: 0,
    minChunkMin: null,
    noChunks: index % 17 === 0,
    dailyCapMin: index % 23 === 0 ? 60 : null,
    scheduleId: null,
    deadline,
    start: null,
    fixed: null,
  }
}

function snapshot(scale) {
  const lunch = { id: "lunch", start: instant(0, 12 * 60), end: instant(0, 13 * 60), allDay: false }
  return {
    timeZone: "Europe/London",
    defaultScheduleId: "work",
    schedules: [
      schedule("work", "Work hours", WEEK.slice(0, 5), "09:00", "17:30"),
      schedule("any", "Any time", WEEK, "07:00", "22:00"),
    ],
    overrides: [],
    busy: [{ ...lunch, repeat: { freq: "daily", interval: 1 }, bufferBeforeMin: null, bufferAfterMin: null }],
    external: Array.from({ length: 40 }, (_, index) => meeting(index)),
    blocks: [],
    todos: Array.from({ length: 200 }, (_, index) => todo(index, scale)),
    buffers: { beforeMeetingMin: 0, afterMeetingMin: 10, betweenBlocksMin: 0, breakAfterMin: null, breakMin: null },
    settings: {
      defaultEstimateMin: 30,
      defaultMinChunkMin: 30,
      freezeWindowMin: 60,
      horizonDays: 14,
      warnMarginDays: { soft: 1, hard: 2 },
      dayLoadWarnPercent: 85,
    },
  }
}

function withPlan(input) {
  const { adds } = place(input, NOW, "repair")
  const blocks = adds.map((add, index) => ({ ...add, id: `b${index}`, pinned: false, doneMin: 0 }))
  return { ...input, blocks }
}

function measure(name, input) {
  const times = []
  for (let round = 0; round < 31; round++) {
    const started = performance.now()
    place(input, NOW, "repair")
    times.push(performance.now() - started)
  }
  const sorted = times.slice(1).sort((a, b) => a - b)
  const [median, p95] = [sorted[15], sorted[28]].map((ms) => ms.toFixed(1))
  const result = place(input, NOW, "repair")
  const counts = `${input.blocks.length} blocks in, ${result.adds.length} added, ${result.unplaced.length} unplaced`
  console.log(`${name}: median ${median} ms, p95 ${p95} ms, first ${times[0].toFixed(1)} ms (${counts})`)
}

// The first is the case that fits; the second is an overloaded calendar, the worst one.
measure("fits, empty calendar", snapshot(10))
measure("fits, repair of a valid plan", withPlan(snapshot(10)))
measure("overloaded, empty calendar", snapshot(45))
measure("overloaded, repair of a valid plan", withPlan(snapshot(45)))
