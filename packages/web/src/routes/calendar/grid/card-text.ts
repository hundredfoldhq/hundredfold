import type { BlockWire, BusyWire, ExternalWire, PreviewWire } from "@/lib/calendar-api"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { Ban, Check, Clock, Globe, Pin, Repeat, Sparkles, TriangleAlert, type IconComponent } from "@/components/ui/icon"
import { busyKindName, busyName, DEADLINE_STATE } from "../labels"
import { chunkOf, isDone, type CalendarItem } from "../model"

/* What a card says and how it is tinted. The tint never says anything the words and the icon do not. */

export type Tone = "work" | "pinned" | "done" | "busy" | "block" | "event" | "warning" | "danger" | "skipped" | "preview"

export interface CardText {
  title: string
  sub: string
  icon: IconComponent
  tone: Tone
  struck?: boolean
  /** The second line is a note: wrapped as far as the card has room, then cut, and said whole in the card's name. */
  wrapSub?: boolean
  /** What the card's accessible name says before its second line and its time, where that is not the title. */
  name?: string
  /** Its length is a guess until a person confirms it: drawn dashed, and said in words. */
  guess?: boolean
}

/** Opaque, as the mock-ups draw them: hour lines and closed hours pass behind a card, not through its words. */
export const TONE_CLASS: Record<Tone, string> = {
  work: "bg-[color-mix(in_oklab,var(--accent)_15%,var(--bg))] border-[color-mix(in_oklab,var(--accent)_32%,transparent)]",
  pinned: "bg-[color-mix(in_oklab,var(--system-purple)_13%,var(--bg))] border-[color-mix(in_oklab,var(--system-purple)_36%,transparent)]",
  done: "bg-[var(--bg)] border-[var(--separator)]",
  busy: "bg-[var(--default)] border-[color-mix(in_oklab,var(--foreground)_10%,transparent)]",
  // Hatching is blocked time, and nothing else: a note sits inside it, over a plain ground so it reads.
  block: "border-transparent bg-[var(--bg)] bg-[repeating-linear-gradient(135deg,transparent,transparent_5px,var(--fill-secondary)_5px,var(--fill-secondary)_7px)]",
  // A fixed event is outlined, as every event is, and keeps work out of its time.
  event: "bg-[var(--bg)] border-[var(--text-primary)]",
  warning: "bg-[color-mix(in_oklab,var(--accent)_15%,var(--bg))] border-[var(--warning)]",
  danger: "bg-[color-mix(in_oklab,var(--danger)_15%,var(--bg))] border-[var(--danger)]",
  // A skipped occurrence stays on its day, faded and dashed, and says so in words.
  skipped: "border-dashed border-[var(--separator)] bg-[var(--bg)] opacity-60",
  // A repeat that is not a Todo yet: dashed, as the look rules say, and never filled as work is.
  preview: "border-dashed border-[color-mix(in_oklab,var(--accent)_55%,transparent)] bg-[var(--bg)]",
}

function riskTone(block: BlockWire): Tone | undefined {
  if (block.deadlineState === "will_miss" || block.deadlineState === "missed") return "danger"
  return block.deadlineState === "at_risk" ? "warning" : undefined
}

function blockLook(block: BlockWire): Pick<CardText, "icon" | "tone" | "struck" | "guess"> {
  if (!block.todoId) return { icon: Ban, tone: "busy" }
  if (isDone(block)) return { icon: Check, tone: "done", struck: true }
  const pinned = block.pinned || block.source === "fixed"
  const risk = riskTone(block)
  if (risk) return { icon: TriangleAlert, tone: risk }
  if (pinned) return { icon: block.source === "fixed" ? Clock : Pin, tone: "pinned" }
  return { icon: Sparkles, tone: "work", guess: guessText(block) !== "" }
}

/** `Suggested ~45m`: an estimate nobody has confirmed, marked with whose guess it is (FR-013). */
function guessText(block: BlockWire): string {
  if (!block.estimateMin || !block.estimateKind || block.estimateKind === "confirmed" || isDone(block)) return ""
  return `${block.estimateKind === "suggested" ? "Suggested" : "Default"} ~${formatMinutes(block.estimateMin)}`
}

function progressText(block: BlockWire): string {
  if (isDone(block)) return "Done"
  return block.doneMin > 0 ? `${formatMinutes(block.doneMin)} done` : ""
}

/** What a block of a repeating Todo's occurrence adds: it was skipped, or it heads a stack of overdue ones (FR-043, FR-045). */
export interface RepeatLook {
  skipped: boolean
  /** "×2 overdue" on the oldest open occurrence of a stack, else "". */
  stack: string
}

const repeatNote = (repeat?: RepeatLook): string => (repeat?.skipped ? "Skipped" : repeat?.stack ?? "")

/** The second line of a block: the Todo, which chunk this is, and every state its tint stands for. */
function blockSub(block: BlockWire, blocks: BlockWire[], parentId: string | undefined, repeat?: RepeatLook): string {
  if (!block.todoId) return "Busy"
  const chunk = chunkOf(blocks, block)
  const state = block.deadlineState && block.deadlineState !== "on_track" && !isDone(block) ? DEADLINE_STATE[block.deadlineState] : ""
  const kind = block.source === "fixed" ? "Fixed time" : block.pinned ? "Pinned" : ""
  return [
    repeatNote(repeat), state, block.todoId, parentId && `under ${parentId}`, chunk && `${chunk.index} of ${chunk.of}`, kind, guessText(block), progressText(block),
  ].filter(Boolean).join(" · ")
}

/** Where an event came from, the Todo made of it, and whether work may be placed over it. */
export const eventSub = ({ todoId, ignored }: ExternalWire): string =>
  ["Google", todoId, ignored && "Ignored"].filter(Boolean).join(" · ")

/** What a repeat that has no Todo yet says it is, in words, so a dash is never all that tells it from a Todo. */
export const PREVIEW_SUB = "Repeating, not a Todo yet"

/** A repeat that is private to a reader has no title to give; it is still a repeat, and says so. */
export const previewTitle = (preview: PreviewWire): string => preview.title || "Repeating Todo"

const previewText = (preview: PreviewWire): CardText => ({ title: previewTitle(preview), sub: PREVIEW_SUB, icon: Repeat, tone: "preview" })

/** A Block time says its note, which is why it was blocked; the others say what kind of time they are. */
function busyText(busy: BusyWire): CardText {
  const kind = busyKindName(busy)
  if (busy.kind === "block" && !busy.allDay) return { title: busyName(busy), sub: busy.note ?? "", icon: Ban, tone: "block", wrapSub: true, name: busy.title ? kind : "" }
  return { title: busyName(busy), sub: busy.repeat ? `${kind} · Repeats` : kind, icon: busy.repeat ? Repeat : Ban, tone: busy.kind === "event" && !busy.allDay ? "event" : "busy" }
}

const externalText = (external: ExternalWire): CardText => ({ title: external.title ?? "Busy", sub: eventSub(external), icon: Globe, tone: "busy" })

export function cardText(item: CalendarItem, blocks: BlockWire[], parentId?: string, repeat?: RepeatLook): CardText {
  if (item.kind === "block") {
    const look: Pick<CardText, "icon" | "tone" | "struck"> = repeat?.skipped ? { icon: Ban, tone: "skipped", struck: true } : blockLook(item.block)
    return { title: item.block.title ?? "Busy", sub: blockSub(item.block, blocks, parentId, repeat), ...look }
  }
  if (item.kind === "busy") return busyText(item.busy)
  return item.kind === "preview" ? previewText(item.preview) : externalText(item.external)
}
