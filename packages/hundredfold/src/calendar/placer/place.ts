/**
 * The placer (plan §2): `place(snapshot, now, mode)` is pure and deterministic.
 * It reads no store, config or clock, and writes nothing; the caller applies
 * the adds, moves and removes it returns.
 */

import { buildCalendar, type Calendar } from "./free.js"
import type { Job } from "./order.js"
import type { OpenTime } from "./freed.js"
import { runPass, toPlanBlock, type Pass, type PlanBlock } from "./pass.js"
import { atRiskList, dayLoads, deadlineStatuses, hardAtRisk, unplacedWork } from "./risk.js"
import type { DeadlineStatus, Instant, PlaceMode, PlacerAdd, PlacerBlock, PlacerMove, PlacerRemove, PlacerResult, PlacerSnapshot, PlacerStanding } from "./types.js"
import { toInstant, toMin } from "../time.js"

export { expandBusy } from "./repeat.js"
export type { OpenTime } from "./freed.js"
export type * from "./types.js"

/**
 * The replan the deadline states are read from. It follows each deadline past
 * the horizon, and runs a second time when a hard one has to go first.
 */
function dryRun(calendar: Calendar, from?: readonly PlanBlock[]): { pass: Pass; urgent: Set<string> } {
  const until = (job: Job) => Math.min(calendar.end, Math.max(calendar.horizonEnd, job.dueAt ?? 0))
  const options = { mode: "replan", until, from, fresh: true } as const
  const plain = runPass(calendar, { ...options, urgent: new Set() })
  const urgent = hardAtRisk(calendar, plain)
  const pass = urgent.size === 0 ? plain : runPass(calendar, { ...options, urgent })
  return { pass, urgent }
}

interface Changes {
  adds: PlacerAdd[]
  moves: PlacerMove[]
  removes: PlacerRemove[]
}

const spanOf = (block: PlanBlock) => ({ start: toInstant(block.start), end: toInstant(block.end) })

function moveOf(block: PlacerBlock, to: PlanBlock, reason: string): PlacerMove {
  const from = { start: block.start, end: block.end }
  return { blockId: block.id, todoId: block.todoId, ...spanOf(to), from, reason }
}

/** Blocks the pass kept under their own id but changed. */
function changedInPlace(before: readonly PlacerBlock[], after: ReadonlyMap<string, PlanBlock>): PlacerMove[] {
  return before.flatMap((block) => {
    const now = after.get(block.id)
    if (!now || (now.start === toMin(block.start) && now.end === toMin(block.end))) return []
    return [moveOf(block, now, now.reason!)]
  })
}

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

/**
 * A block let go and placed again is one move, not a remove and an add, and one
 * placed back where it was is no change at all.
 */
function replaced(released: { block: PlacerBlock; reason: string }[], added: PlanBlock[]): Changes {
  const spare = [...added].sort((a, b) => a.start - b.start)
  const takeFirst = (match: (add: PlanBlock) => boolean) => {
    const index = spare.findIndex(match)
    return index < 0 ? undefined : spare.splice(index, 1)[0]
  }
  const fits = (block: PlacerBlock) => (add: PlanBlock) => add.todoId === block.todoId && add.source === "placer" && block.source !== "fixed"
  const unmatched = released.filter(({ block }) => {
    const same = takeFirst((add) => fits(block)(add) && add.start === toMin(block.start) && add.end === toMin(block.end))
    return !same
  })
  const changes: Changes = { adds: [], moves: [], removes: [] }
  for (const { block, reason } of unmatched.sort((a, b) => toMin(a.block.start) - toMin(b.block.start))) {
    const to = takeFirst(fits(block))
    if (to) changes.moves.push(moveOf(block, to, `${reason}; ${lowerFirst(to.reason!)}`))
    else changes.removes.push({ blockId: block.id, todoId: block.todoId, reason })
  }
  changes.adds = spare.map((add) => ({
    todoId: add.todoId,
    ...spanOf(add),
    source: add.source === "fixed" ? "fixed" : "placer",
    reason: add.reason!,
  }))
  return changes
}

function changesFrom(before: readonly PlacerBlock[], pass: Pass): Changes {
  const after = new Map(pass.blocks.flatMap((block) => (block.id === null ? [] : [[block.id, block] as const])))
  const reasons = new Map(pass.released.map(({ block, reason }) => [block.id, reason]))
  const released = before.filter((block) => !after.has(block.id)).map((block) => ({ block, reason: reasons.get(block.id)! }))
  const added = pass.blocks.filter((block) => block.id === null)
  const changes = replaced(released, added)
  return { ...changes, moves: [...changedInPlace(before, after), ...changes.moves] }
}

/**
 * How many times one repair may go over the calendar. The slowest of the crowded random calendars tried took 26, and nothing in the
 * placer holds it to a number: a repair that gets here stops, and the next one goes on from there.
 */
const MAX_PASSES = 40

/** The time each Todo's blocks hold, to tell whether a pass changed any. */
const heldTimes = (blocks: readonly PlanBlock[]): string =>
  blocks.map(({ todoId, start, end, source }) => `${todoId} ${start} ${end} ${source === "fixed"}`).sort().join()

/**
 * One pass, or for a repair of a calendar with work aimed at a time of day, one after another until nothing changes. Work that slides
 * up behind aimed work can have that move again at its next turn, the other slides after it, and so on. Left to later repairs, that
 * shifted blocks a few minutes at a time for over an hour. Each pass is told what the one before left open, as the next repair would
 * be, so the work ends where those repairs would have left it. The dry run is that of the calendar as it ends.
 */
function settle(calendar: Calendar, mode: PlaceMode, openBefore: OpenTime | undefined): { dry: Pass; pass: Pass } {
  // What another calendar holds is put in every pass, and is not this one's to start from.
  const elsewhere = new Set<string | null>(calendar.snapshot.elsewhere?.map((block) => block.id))
  // The next repair would find what a pass placed, or added as the snapshot said, as rows like any other: each with an id of its
  // own, which orders name blocks by, and free to move.
  const placed = new Set<string>()
  const carried = ({ stands: _stands, ...block }: PlanBlock): PlanBlock => {
    if (block.id !== null) return block
    const id = `pass:${placed.size}`
    placed.add(id)
    return { ...block, id }
  }
  const once = (open: OpenTime | undefined, from?: readonly PlanBlock[]) => {
    const dry = dryRun(calendar, from)
    const pass = runPass(calendar, { mode, urgent: dry.urgent, until: () => calendar.horizonEnd, openBefore: open, from })
    const left = pass.blocks.filter((block) => !elsewhere.has(block.id)).map(carried)
    return { dry: dry.pass, pass, left, changed: heldTimes(left) !== heldTimes(from ?? calendar.snapshot.blocks.map(toPlanBlock)) }
  }
  let last = once(openBefore)
  const released = [...last.pass.released]
  const aimed = mode === "repair" && last.pass.jobs.some((job) => job.schedulable && job.preferred)
  for (let passes = 1; aimed && last.changed && passes < MAX_PASSES; passes++) {
    last = once(last.pass.open, last.left)
    released.push(...last.pass.released)
  }
  // To the caller, what a pass placed is still to be added.
  const blocks = last.pass.blocks.map((block) => (block.id !== null && placed.has(block.id) ? { ...block, id: null } : block))
  return { dry: last.dry, pass: { ...last.pass, blocks, released } }
}

export interface Placed extends PlacerResult {
  open: OpenTime
}

/** `place`, for a caller that keeps the calendar: work slides forward into what has opened since `openBefore`, and it is told what is open now. */
export function placeSince(snapshot: PlacerSnapshot, now: Instant, mode: PlaceMode, openBefore: OpenTime | undefined): Placed {
  const calendar = buildCalendar(snapshot, Math.ceil(Date.parse(now) / 60_000))
  const { dry, pass: actual } = settle(calendar, mode, openBefore)
  const deadlines = deadlineStatuses(calendar, dry)
  const unplaced = unplacedWork(calendar, actual)
  return {
    ...changesFrom(snapshot.blocks, actual),
    atRisk: atRiskList(calendar, actual, deadlines, unplaced),
    deadlines,
    unplaced,
    days: dayLoads(calendar, actual),
    open: actual.open,
  }
}

export function place(snapshot: PlacerSnapshot, now: Instant, mode: PlaceMode): PlacerResult {
  const { open: _open, ...result } = placeSince(snapshot, now, mode, undefined)
  return result
}

/** The deadline states alone, for a caller that asks what a change would do to them: they come from the dry run, so nothing is placed. */
export function deadlinesOf(snapshot: PlacerSnapshot, now: Instant): DeadlineStatus[] {
  const calendar = buildCalendar(snapshot, Math.ceil(Date.parse(now) / 60_000))
  return deadlineStatuses(calendar, dryRun(calendar).pass)
}

/**
 * The blocks a placement of `snapshot` in `mode` would add, with the reason for each: where a Todo goes before the days to
 * come that wait for it are reserved (`calendar/preview-orders.ts`). Nothing is applied.
 */
export function trialBlocks(snapshot: PlacerSnapshot, now: Instant, mode: PlaceMode): PlacerStanding[] {
  const calendar = buildCalendar(snapshot, Math.ceil(Date.parse(now) / 60_000))
  const pass = runPass(calendar, { mode, urgent: dryRun(calendar).urgent, until: () => calendar.horizonEnd })
  return pass.blocks.filter((block) => block.id === null && block.source === "placer")
    .map((block) => ({ todoId: block.todoId, ...spanOf(block), reason: block.reason! }))
}

/**
 * Where the work of the Todos in `ids` that have no block yet goes, from one repair pass over `snapshot`: the time a repeat's
 * occurrences are shown at before their Todos exist (`calendar/preview-plan.ts`). Nothing is applied. A Todo with no room before the
 * horizon is left out.
 */
export function plannedSpans(snapshot: PlacerSnapshot, now: Instant, ids: ReadonlySet<string>): Map<string, Array<{ start: Instant; end: Instant }>> {
  const calendar = buildCalendar(snapshot, Math.ceil(Date.parse(now) / 60_000))
  const pass = runPass(calendar, { mode: "repair", urgent: new Set(), until: () => calendar.horizonEnd })
  const found = new Map<string, Array<{ start: Instant; end: Instant }>>()
  for (const block of pass.blocks) {
    if (block.id !== null || !ids.has(block.todoId)) continue
    found.set(block.todoId, [...(found.get(block.todoId) ?? []), spanOf(block)])
  }
  return found
}
