/** Builders for placer snapshots. Everything is UTC unless a test says otherwise. */

import { place } from "../place.js"
import type {
  PlaceMode,
  PlacerBlock,
  PlacerBusyBlock,
  PlacerExternalEvent,
  PlacerResult,
  PlacerSchedule,
  PlacerSnapshot,
  PlacerTodo,
  Weekday,
} from "../types.js"

/** Monday 4 January 2027, so the day of the month reads as the weekday: 4 is Monday, 8 is Friday. */
export const at = (day: number, clock: string) => `2027-01-${String(day).padStart(2, "0")}T${clock}:00.000Z`

export const MONDAY_8AM = at(4, "08:00")

const EVERY_DAY: Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

export function schedule(id: string, days: readonly Weekday[], ...ranges: [string, string][]): PlacerSchedule {
  const name = id === "work" ? "Work hours" : id === "any" ? "Any time" : id
  return { id, name, timeZone: null, weekly: Object.fromEntries(days.map((day) => [day, ranges])) }
}

export const WORK = schedule("work", EVERY_DAY.slice(0, 5), ["09:00", "17:30"])
export const ANY = schedule("any", EVERY_DAY, ["07:00", "22:00"])

export function snapshot(parts: Partial<PlacerSnapshot> = {}): PlacerSnapshot {
  return {
    timeZone: "UTC",
    defaultScheduleId: "work",
    schedules: [WORK, ANY],
    overrides: [],
    busy: [],
    external: [],
    blocks: [],
    todos: [],
    buffers: { beforeMeetingMin: 0, afterMeetingMin: 10, betweenBlocksMin: 0, breakAfterMin: null, breakMin: null },
    settings: {
      defaultEstimateMin: 30,
      defaultMinChunkMin: 30,
      freezeWindowMin: 60,
      horizonDays: 14,
      warnMarginDays: { soft: 1, hard: 2 },
      dayLoadWarnPercent: 85,
    },
    ...parts,
  }
}

export function todo(id: string, parts: Partial<PlacerTodo> = {}): PlacerTodo {
  return {
    id,
    closed: false,
    autoSchedule: true,
    priority: 2,
    createdAt: at(1, "00:00"),
    estimateMin: 60,
    estimateKind: "confirmed",
    progressMin: 0,
    minChunkMin: null,
    noChunks: false,
    dailyCapMin: null,
    scheduleId: null,
    deadline: null,
    start: null,
    fixed: null,
    ...parts,
  }
}

export const soft = (when: string) => ({ due: { at: when }, kind: "soft" as const })
export const hard = (when: string) => ({ due: { at: when }, kind: "hard" as const })

export function block(id: string, todoId: string, start: string, end: string, parts: Partial<PlacerBlock> = {}): PlacerBlock {
  return { id, todoId, start, end, source: "placer", pinned: false, doneMin: 0, ...parts }
}

export function busy(id: string, start: string, end: string, parts: Partial<PlacerBusyBlock> = {}): PlacerBusyBlock {
  return { id, start, end, allDay: false, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, ...parts }
}

export function meeting(id: string, start: string, end: string, parts: Partial<PlacerExternalEvent> = {}): PlacerExternalEvent {
  return { id, start, end, allDay: false, busy: true, ignored: false, bufferBeforeMin: null, bufferAfterMin: null, ...parts }
}

/** The blocks as they stand once a result is applied, the way the store would. */
export function applied(input: PlacerSnapshot, result: PlacerResult): PlacerSnapshot {
  const gone = new Set(result.removes.map((removed) => removed.blockId))
  const moved = new Map(result.moves.map((move) => [move.blockId, move]))
  const kept = input.blocks
    .filter((existing) => !gone.has(existing.id))
    .map((existing) => {
      const move = moved.get(existing.id)
      return move ? { ...existing, start: move.start, end: move.end } : existing
    })
  const taken = new Set(kept.map((existing) => existing.id))
  const added = result.adds.map((add, index) => {
    // Applied again and again, the same count, place and start come round: a store never gives two blocks one id.
    let id = `new-${input.blocks.length}-${index}-${add.start}`
    while (taken.has(id)) id += "+"
    return block(id, add.todoId, add.start, add.end, { source: add.source, pinned: add.source === "fixed" })
  })
  return { ...input, blocks: [...kept, ...added] }
}

/** `"4 09:00-10:00"` for each block of a Todo, in time order. */
export function timesOf(plan: PlacerSnapshot, todoId: string): string[] {
  return plan.blocks
    .filter((existing) => existing.todoId === todoId)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((existing) => `${Number(existing.start.slice(8, 10))} ${existing.start.slice(11, 16)}-${existing.end.slice(11, 16)}`)
}

export function run(input: PlacerSnapshot, mode: PlaceMode = "repair", now = MONDAY_8AM) {
  const result = place(input, now, mode)
  return { result, plan: applied(input, result) }
}

export function stateOf(result: PlacerResult, todoId: string) {
  return result.deadlines.find((status) => status.todoId === todoId)?.state
}
