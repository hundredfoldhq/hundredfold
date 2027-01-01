import type { BlockWire, BusyWire, CalendarWire, ExternalWire, PreviewWire } from "@/lib/calendar-api"
import { OUT_OF_ORDER, skippedBecause, type OrderEnd } from "@/lib/orders"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { Check, Pin, Repeat, TriangleAlert, type IconComponent } from "@/components/ui/icon"
import { boardLook, NO_BOARD, type BoardLook } from "../board"
import { busyKindName, busyName, DEADLINE_STATE } from "../labels"
import { chunkOf, isDone, isEventDone, type CalendarItem } from "../model"

/* What a card says and how it is drawn (CALENDAR-LOOK.md, rules 4, 6 and 9). The fill says what a thing is and the colour
 * whose board it is on, and neither says anything the words of its name do not. */

/** What a thing is: solid, tinted, outlined, flat grey, hatched or dashed (calendar.css). */
export type Tone = "work" | "done" | "skipped" | "event" | "off" | "block" | "preview"

export interface CardText {
  title: string
  /** Said before the title, in words, however small the card: its order is not kept. */
  flag?: string
  /** Everything else its name says, whatever the card has room for. */
  sub: string
  /** The second line, after the time: how much of the Todo this is, and whose guess its length is. */
  detail: string
  /** A Todo with a preferred time, on a block that is not its fixed time: "around 12:30", drawn where there is room for it. */
  around?: string
  tone: Tone
  /** Done, will miss its deadline, pinned or repeats. Nothing has an icon for what it is. */
  mark?: IconComponent
  board: BoardLook
  /** A Todo's number, for a card with the column to itself. */
  todoId?: string
  /** Why the time is blocked, set inside the hatching as far as it has room. */
  note?: string
  /** It takes no time from the plan: ignored, or free in Google. */
  faint?: boolean
}

/** `~45m`: an estimate nobody has confirmed. The name says whose guess it is (FR-013). */
const isGuess = (block: BlockWire): boolean => Boolean(block.estimateMin && block.estimateKind && block.estimateKind !== "confirmed" && !isDone(block))

const guessName = (block: BlockWire): string =>
  (isGuess(block) ? `${block.estimateKind === "suggested" ? "Suggested" : "Default"} ~${formatMinutes(block.estimateMin!)}` : "")

function progressText(block: BlockWire): string {
  if (isDone(block)) return "Done"
  return block.doneMin > 0 ? `${formatMinutes(block.doneMin)} done` : ""
}

/** What a block of a repeating Todo's occurrence adds: it was skipped, or it heads a stack of overdue ones (FR-043, FR-045). */
export interface RepeatLook {
  skipped: boolean
  /** It was skipped because the one it must come after was: that one. */
  skippedFor?: OrderEnd | null
  /** "×2 overdue" on the oldest open occurrence of a stack, else "". */
  stack: string
}

/** What is known of a block beyond itself. */
export interface BlockContext {
  blocks: BlockWire[]
  parentId?: string
  repeat?: RepeatLook
  /** It overlaps time that is taken (a meeting, blocked time), and is kept there. */
  conflict?: boolean
}

const late = (block: BlockWire): boolean => Boolean(block.deadlineState && block.deadlineState !== "on_track") && !isDone(block)

/** The one icon a block may have, the most pressing of what is true of it. */
function markOf(block: BlockWire, { repeat, conflict }: BlockContext): IconComponent | undefined {
  if (repeat?.skipped) return undefined
  if (isDone(block)) return Check
  if (late(block) || conflict || block.outOfOrder) return TriangleAlert
  if (block.pinned || block.source === "fixed") return Pin
  return repeat ? Repeat : undefined
}

const chunkText = (blocks: BlockWire[], block: BlockWire): string => {
  const chunk = chunkOf(blocks, block)
  return chunk ? `${chunk.index} of ${chunk.of}` : ""
}

const held = (block: BlockWire): string => (block.source === "fixed" ? "Fixed time" : block.pinned ? "Pinned" : "")

/** The time its Todo prefers, for a block the calendar placed: a block somebody put there is where they chose. */
const aroundText = (block: BlockWire): string => (block.preferredTime && block.source !== "fixed" && !isDone(block) ? `around ${block.preferredTime}` : "")

function toneOf(block: BlockWire, repeat: RepeatLook | undefined): Tone {
  if (repeat?.skipped) return "skipped"
  return isDone(block) ? "done" : "work"
}

const skippedWords = ({ skippedFor }: RepeatLook): string => (skippedFor === undefined ? "Skipped" : skippedBecause(skippedFor))

/** The Todo, which chunk of it this is, and every state its look stands for, in words. */
function blockName(block: BlockWire, context: BlockContext): string {
  const { repeat, parentId, conflict, blocks } = context
  return [
    repeat?.skipped ? skippedWords(repeat) : repeat?.stack, late(block) && DEADLINE_STATE[block.deadlineState!], conflict && "Overlaps time that is taken", block.todoId,
    parentId && `under ${parentId}`, chunkText(blocks, block), held(block), aroundText(block), guessName(block), progressText(block),
  ].filter(Boolean).join(" · ")
}

function blockText(block: BlockWire, board: BoardLook, context: BlockContext): CardText {
  if (!block.todoId) return { title: block.title ?? "Busy", sub: "", detail: "", tone: "off", board: NO_BOARD }
  const { repeat, blocks } = context
  const state = repeat?.skipped ? "Skipped" : repeat?.stack
  return {
    title: block.title ?? "Busy", flag: block.outOfOrder ? OUT_OF_ORDER : undefined, sub: blockName(block, context), tone: toneOf(block, repeat), mark: markOf(block, context), board, todoId: block.todoId,
    detail: [state, chunkText(blocks, block), isGuess(block) && `~${formatMinutes(block.estimateMin!)}`].filter(Boolean).join(" · "),
    around: aroundText(block) || undefined,
  }
}

/** Where an event came from, the Todo made of it, and whether work may be placed over it. */
export const eventSub = ({ todoId, ignored }: ExternalWire): string =>
  ["Google", todoId, ignored && "Ignored"].filter(Boolean).join(" · ")

/** What a repeat that has no Todo yet says it is, in words, so a dash is never all that tells it from a Todo. */
export const PREVIEW_SUB = "Repeating, not a Todo yet"
/** Said where there is room on a repeat that has no set time: the calendar picked this time, and its Todo will take it. */
export const PLANNED_DETAIL = "Time chosen by the calendar"

/** A repeat that is private to a reader has no title to give; it is still a repeat, and says so. */
export const previewTitle = (preview: PreviewWire): string => preview.title || "Repeating Todo"

/** Blocked time says its note in the hatching; an event is outlined; the rest is flat grey. */
function busyText(busy: BusyWire): CardText {
  const kind = busyKindName(busy)
  const title = busyName(busy)
  const sub = [title !== kind && kind, busy.repeat && "Repeats", busy.note].filter(Boolean).join(" · ")
  if (busy.kind === "block" && !busy.allDay) return { title, sub, detail: "", tone: "block", board: NO_BOARD, note: [busy.title, busy.note].filter(Boolean).join(": ") || "Blocked" }
  const event = busy.kind === "event" && !busy.allDay
  return { title, sub, detail: "", tone: event ? "event" : "off", mark: event && busy.repeat ? Repeat : undefined, board: NO_BOARD }
}

const externalText = (external: ExternalWire): CardText => ({
  title: external.title ?? "Busy", sub: [eventSub(external), external.todoId && (external.todoDone || (external.doneMin ?? 0) > 0) && "Done"].filter(Boolean).join(" · "), detail: "", tone: "event",
  board: NO_BOARD, faint: external.ignored || external.busy === false, mark: isEventDone(external) ? Check : undefined,
})

/** The blocks that lie over time that is taken, which carry the At risk icon (the placer lists them as conflicts). */
export const conflictsIn = (data: Pick<CalendarWire, "atRisk">): ReadonlySet<string> =>
  new Set(data.atRisk.flatMap((item) => (item.kind === "conflict" && item.blockId ? [item.blockId] : [])))

export function cardText(item: CalendarItem, data: Pick<CalendarWire, "blocks" | "boards">, context: Omit<BlockContext, "blocks"> = {}): CardText {
  if (item.kind === "block") return blockText(item.block, boardLook(data, item.block.board, item.block.project), { ...context, blocks: data.blocks })
  if (item.kind === "busy") return busyText(item.busy)
  if (item.kind === "external") return externalText(item.external)
  const { preview } = item
  return { title: previewTitle(preview), sub: PREVIEW_SUB, detail: preview.planned ? PLANNED_DETAIL : "", tone: "preview", mark: Repeat, board: boardLook(data, preview.board, preview.project) }
}
