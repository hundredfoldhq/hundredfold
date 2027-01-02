/** A note's content as Markdown can say it. Both the document and a parsed text are read into these. */
import type { AppPlace } from "../../../shared/gateway-events.js"

/** The formatting Markdown has. A note's text can hold more (a colour, underline), which is never read or written here. */
export interface Marks {
  bold?: true
  italic?: true
  strike?: true
  code?: true
  link?: string
}

export const MARK_KEYS = ["bold", "italic", "strike", "code", "link"] as const

export interface Run {
  insert: string
  attributes?: Marks
}

export type Delta = Run[]

export type ParagraphType = "text" | "quote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
export type ListType = "bulleted" | "numbered" | "todo"

interface Base {
  /** The document's block, when this was read from a document. */
  id?: string
  /** The line of the parsed Markdown it starts on, from 1, when this was parsed. */
  line?: number
  children: Block[]
}

export type Block = Base &
  (
    | { kind: "paragraph"; type: ParagraphType; text: Delta }
    | { kind: "list"; type: ListType; text: Delta; checked: boolean; order: number | null }
    | { kind: "code"; code: string; language: string | null }
    | { kind: "divider" }
    | { kind: "table"; rows: Delta[][] }
    | { kind: "image"; address: string; caption: string }
    | { kind: "file"; address: string; name: string }
    | ({ kind: "app" } & AppPlace)
  )

export type BlockKind = Block["kind"]

export const plain = (delta: Delta): string => delta.map((run) => run.insert).join("")

/** Whether anything is there to be seen: spaces alone are nothing, but one that carries a link shows it. */
export const shows = (delta: ReadonlyArray<{ insert?: unknown; attributes?: { link?: unknown } }>): boolean =>
  delta.some((run) => !!run.attributes?.link || (typeof run.insert === "string" && run.insert.trim() !== ""))

/** Joins neighbouring runs that are marked alike and drops empty ones. */
export function tidy(delta: Delta): Delta {
  const out: Delta = []
  for (const run of delta) {
    if (!run.insert) continue
    const last = out.at(-1)
    if (last && sameMarks(last.attributes, run.attributes)) last.insert += run.insert
    else out.push(run.attributes ? { insert: run.insert, attributes: { ...run.attributes } } : { insert: run.insert })
  }
  return out
}

export const sameMarks = (a: Marks | undefined, b: Marks | undefined): boolean =>
  MARK_KEYS.every((key) => a?.[key] === b?.[key])

/** The marks of every UTF-16 unit of a delta. */
export function marksByUnit(delta: Delta): (Marks | undefined)[] {
  const out: (Marks | undefined)[] = []
  for (const run of delta) for (let i = 0; i < run.insert.length; i++) out.push(run.attributes)
  return out
}

/** The formatting of the runs from `from` to `to`, counted in UTF-16 units. */
export function sliceDelta(delta: Delta, from: number, to: number): Delta {
  const out: Delta = []
  let at = 0
  for (const run of delta) {
    const start = Math.max(from - at, 0)
    const end = Math.min(to - at, run.insert.length)
    if (end > start) out.push({ insert: run.insert.slice(start, end), ...(run.attributes && { attributes: run.attributes }) })
    at += run.insert.length
  }
  return out
}

/** Blocks in the order their Markdown is written, each with the block it is under. */
export function flatten(blocks: Block[], parent: Block | null = null): { block: Block; parent: Block | null }[] {
  return blocks.flatMap((block) => [{ block, parent }, ...flatten(block.children, block)])
}
