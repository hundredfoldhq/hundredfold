import type { BlockWire, ExternalWire } from "@/lib/calendar-api"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { Ban, Check, Clock, Globe, Pin, Repeat, Sparkles, TriangleAlert, type IconComponent } from "@/components/ui/icon"
import { DEADLINE_STATE } from "../labels"
import { chunkOf, isDone, type CalendarItem } from "../model"

/* What a card says and how it is tinted. The tint never says anything the words and the icon do not. */

export type Tone = "work" | "pinned" | "done" | "busy" | "warning" | "danger"

export interface CardText {
  title: string
  sub: string
  icon: IconComponent
  tone: Tone
  struck?: boolean
  /** Its length is a guess until a person confirms it: drawn dashed, and said in words. */
  guess?: boolean
}

export const TONE_CLASS: Record<Tone, string> = {
  work: "bg-[var(--accent-soft)] border-[color-mix(in_oklab,var(--accent)_32%,transparent)]",
  pinned: "bg-[color-mix(in_oklab,var(--system-purple)_13%,var(--bg))] border-[color-mix(in_oklab,var(--system-purple)_36%,transparent)]",
  done: "bg-[var(--bg)] border-[var(--separator)]",
  busy: "bg-[var(--fill-tertiary)] border-[var(--separator)]",
  warning: "bg-[var(--accent-soft)] border-[var(--warning)]",
  danger: "bg-[var(--danger-soft)] border-[var(--danger)]",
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

/** The second line of a block: the Todo, which chunk this is, and every state its tint stands for. */
function blockSub(block: BlockWire, blocks: BlockWire[], parentId: string | undefined): string {
  if (!block.todoId) return "Busy"
  const chunk = chunkOf(blocks, block)
  const state = block.deadlineState && block.deadlineState !== "on_track" && !isDone(block) ? DEADLINE_STATE[block.deadlineState] : ""
  const kind = block.source === "fixed" ? "Fixed time" : block.pinned ? "Pinned" : ""
  return [
    state, block.todoId, parentId && `under ${parentId}`, chunk && `${chunk.index} of ${chunk.of}`, kind, guessText(block), progressText(block),
  ].filter(Boolean).join(" · ")
}

/** Where an event came from, the Todo made of it, and whether work may be placed over it. */
export const eventSub = ({ todoId, ignored }: ExternalWire): string =>
  ["Google", todoId, ignored && "Ignored"].filter(Boolean).join(" · ")

export function cardText(item: CalendarItem, blocks: BlockWire[], parentId?: string): CardText {
  if (item.kind === "block") {
    return { title: item.block.title ?? "Busy", sub: blockSub(item.block, blocks, parentId), ...blockLook(item.block) }
  }
  if (item.kind === "busy") {
    return { title: item.busy.title, sub: item.busy.repeat ? "Busy block · Repeats" : "Busy block", icon: item.busy.repeat ? Repeat : Ban, tone: "busy" }
  }
  return { title: item.external.title ?? "Busy", sub: eventSub(item.external), icon: Globe, tone: "busy" }
}
