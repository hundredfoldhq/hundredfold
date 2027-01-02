// What an agent changed, as the reader has yet to see it (contracts/screens.md, "What an agent changed"). The browser
// keeps the id of a change and nothing of the note.
import type * as Y from "yjs"
import type { NoteChange } from "./api"

const STORE = "hundredfold:notes-seen"
/** How many notes are remembered, the oldest dropped. */
export const SEEN_MOST = 200
/** With nothing remembered, changes this recent count as new. */
const FRESH_MS = 24 * 60 * 60_000

type Seen = Record<string, string>

const read = (): Seen => {
  try {
    const held: unknown = JSON.parse(localStorage.getItem(STORE) ?? "{}")
    return held && typeof held === "object" ? (held as Seen) : {}
  } catch {
    return {}
  }
}

export const lastSeen = (account: string, note: string): string | undefined => read()[`${account}/${note}`]

export function keepSeen(account: string, note: string, change: string): void {
  const key = `${account}/${note}`
  const { [key]: _old, ...rest } = read()
  const entries = [...Object.entries(rest), [key, change] as const].slice(-SEEN_MOST)
  // A browser that keeps nothing only shows the same changes again.
  try {
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(entries)))
  } catch { /* full, or storage is off */ }
}

/** Forgets what was seen of a note, whoever on this browser saw it. */
export function forgetSeen(note: string): void {
  const kept = Object.entries(read()).filter(([key]) => !key.endsWith(`/${note}`))
  try {
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(kept)))
  } catch { /* full, or storage is off */ }
}

/** An agent's own change that is still in effect. */
const counts = (change: NoteChange): boolean => change.agent && change.kind === "edit" && change.undoneBy === null

/**
 * The agents' changes after the last one seen, oldest first. What an agent did before a restore that still stands is
 * not counted: the restore took the note back past it.
 */
export function unseen(changes: readonly NoteChange[], seen: string | undefined, now: number): NoteChange[] {
  const at = changes.findIndex((change) => change.id === seen)
  const restored = changes.findLastIndex((change) => change.kind === "restore" && change.undoneBy === null)
  const from = Math.max(at, restored) + 1
  const after = at >= 0 ? changes.slice(from) : changes.slice(from).filter((change) => now - Date.parse(change.startedAt) < FRESH_MS)
  return after.filter(counts)
}

/** The newest change with nothing still to be seen before it or at it: what may be remembered. */
export function seenUpTo(changes: readonly NoteChange[], waiting: ReadonlySet<string>): string | undefined {
  const first = changes.findIndex((change) => waiting.has(change.id))
  return (first < 0 ? changes.at(-1) : changes[first - 1])?.id
}

export interface AgentChanges {
  /** The agent's name as a change records it. */
  agent: string
  /** Oldest first. */
  changes: NoteChange[]
}

/** One for each agent, in the order of their first change. */
export function byAgent(changes: readonly NoteChange[]): AgentChanges[] {
  const found = new Map<string, NoteChange[]>()
  for (const change of changes) found.set(change.by, [...(found.get(change.by) ?? []), change])
  return [...found].map(([agent, of]) => ({ agent, changes: of }))
}

/** Blocks that hold the note's lines and are not lines themselves. */
const FRAMES = new Set(["affine:page", "affine:surface", "affine:note"])

export interface Touched {
  /** Lines that are there, as the note orders them. */
  lines: string[]
  removed: number
  /** Lines that are gone, where it cannot be told whether the agent or somebody else took them out. */
  gone: number
  /** Something was changed that is no line: the title, or the canvas. */
  other: "title" | "canvas" | null
  /** A block is gone of which it cannot be told whether it was a line, so no number of lines can be said. */
  unsure?: true
}

type Block = Y.Map<unknown>

/** Every block of the note, as it is read from top to bottom. */
export function inOrder(doc: Y.Doc): string[] {
  const blocks = doc.getMap<Block>("blocks")
  const children = (id: string) => (blocks.get(id)?.get("sys:children") as Y.Array<string> | undefined)?.toArray() ?? []
  const order: string[] = []
  const walk = (id: string) => {
    order.push(id)
    children(id).forEach(walk)
  }
  for (const [id, block] of blocks) if (block.get("sys:flavour") === "affine:page") walk(id)
  return order
}

/**
 * Who took out a block that is gone: the agent, somebody else, or either. A change says which blocks it altered and not
 * when, so one of somebody else's that was still open as the agent saved may have done it before or after.
 */
function takenBy(block: string, agents: NoteChange, all: readonly NoteChange[], asked: ReadonlySet<string>): "agent" | "other" | "either" {
  // A person's own changes are not somebody else's: asked of one, as the history does, it would blame itself.
  const others = all.filter((one) => !asked.has(one.id) && (!one.agent || one.by !== agents.by) && one.blocks.includes(block))
  if (others.some((one) => one.startedAt > agents.startedAt)) return "other"
  return others.some((one) => one.endedAt === null || one.endedAt >= agents.startedAt) ? "either" : "agent"
}

/** A line with nothing written in it. */
const blank = (block: Block | undefined): boolean =>
  (block?.get("sys:flavour") === "affine:paragraph" || block?.get("sys:flavour") === "affine:list") && !(block.get("prop:text") as Y.Text | undefined)?.length

const under = (block: Block | undefined): string[] => (block?.get("sys:children") as Y.Array<string> | undefined)?.toArray() ?? []

/**
 * Of the blocks named, those that are things on the canvas and no line of the note's: what stands straight on it, and the
 * empty line of a card that was itself made or moved there.
 */
function notLines(blocks: Y.Map<Block>, named: readonly string[]): Set<string> {
  const straight = [...blocks.values()].filter((block) => block.get("sys:flavour") === "affine:surface").flatMap(under)
  const cards = named.map((id) => blocks.get(id)).filter((block) => block?.get("prop:displayMode") === "edgeless")
  return new Set([...straight, ...cards.flatMap(under).filter((id) => blank(blocks.get(id)))])
}

/**
 * The blocks of `named` that are no line of the note's. The change that names one says so, of what is gone too. One
 * recorded before that was told is judged by the note as it now is, which cannot judge what is gone.
 */
function noLines(blocks: Y.Map<Block>, named: ReadonlyMap<string, NoteChange>): { things: Set<string>; unsure: boolean } {
  const untold = [...named].filter(([, change]) => !change.things).map(([id]) => id)
  const things = notLines(blocks, untold)
  for (const [id, change] of named) if (change.things?.includes(id)) things.add(id)
  return { things, unsure: untold.some((id) => !blocks.has(id)) }
}

/** What is said of lines goes by this and nothing else in the note: its blocks, their order, and which are empty lines. */
export function wordedFrom(doc: Y.Doc, order: readonly string[] = inOrder(doc)): string {
  const blocks = doc.getMap<Block>("blocks")
  return order.map((id) => (blank(blocks.get(id)) ? `${id}-` : id)).join(" ")
}

/** What `changes`, of one agent, did to the note as it now is. `all` is the whole history, and `order` the note's blocks. */
export function touched(doc: Y.Doc, changes: readonly NoteChange[], all: readonly NoteChange[], order: readonly string[]): Touched {
  const blocks = doc.getMap<Block>("blocks")
  const flavour = (id: string) => blocks.get(id)?.get("sys:flavour") as string | undefined
  // By block, the last of the changes that names it.
  const named = new Map(changes.flatMap((change) => change.blocks.map((block) => [block, change] as const)))
  const { things, unsure } = noLines(blocks, named)
  const lines = order.filter((id) => named.has(id) && !FRAMES.has(flavour(id)!) && !things.has(id))
  const asked = new Set(changes.map((change) => change.id))
  const taken = [...named].filter(([id]) => !blocks.has(id) && !things.has(id)).map(([id, change]) => takenBy(id, change, all, asked))
  const flavours = new Set([...named.keys()].map(flavour))
  // A card is named beside its lines as they are written. Named with no line, it was made or moved on the canvas.
  const drawn = flavours.has("affine:surface") || (named.size > 0 && [...named.keys()].every((id) => flavour(id) === "affine:note" || things.has(id)))
  const other = drawn ? "canvas" : flavours.has("affine:page") ? "title" : null
  const removed = taken.filter((by) => by === "agent").length
  return { lines, removed, gone: taken.filter((by) => by === "either").length, other, ...(unsure && { unsure }) }
}

/** False where nothing is left to tell of: what it did, somebody else has since taken out. */
export const anything = ({ lines, removed, gone, other }: Touched): boolean => lines.length + removed + gone > 0 || other !== null

const lines = (count: number) => `${count} ${count === 1 ? "line" : "lines"}`

/** "1 line it touched is gone", or the whole of what is said where that is all. */
function goneLine(gone: number, said: string): string {
  const are = gone === 1 ? "is" : "are"
  if (!said) return `touched ${lines(gone)} that ${are} gone`
  return `${said}. ${gone} ${gone === 1 ? "line" : "lines"} it touched ${are} gone`
}

/** What was altered where no line was: nothing, unless it was the title or the canvas. */
const otherWords = (other: Touched["other"], altered: string): string =>
  other ? `${other === "title" ? altered : "changed"} the ${other}` : ""

/** "changed 3 lines, removed 1". With `takenOut`, nothing was put in: "took words out of 1 line". */
export function did({ lines: changed, removed, gone, other, unsure }: Touched, takenOut = false): string {
  if (unsure) return "changed the note"
  const altered = takenOut ? "took words out of" : "changed"
  const parts = [changed.length && `${altered} ${lines(changed.length)}`, removed && `removed ${changed.length ? removed : lines(removed)}`].filter(Boolean)
  const said = parts.join(", ") || otherWords(other, altered)
  if (gone) return goneLine(gone, said)
  return said || "changed the note"
}

/** What changes since taken back had done. The lines they named are counted, gone or not: what they did is not in the note to be read. */
export function hadDone(doc: Y.Doc, changes: readonly NoteChange[], order: readonly string[], takenOut: boolean): string {
  const { lines: there, removed, other, unsure } = touched(doc, changes, changes, order)
  return did({ lines: [...there, ...Array<string>(removed).fill("")], removed: 0, gone: 0, other, unsure }, takenOut)
}

const selector = (note: string, id: string) => `[data-note-tab="${CSS.escape(note)}"] .human-note [data-block-id="${CSS.escape(id)}"]`

/** The first of each run of marked lines, as the note orders its blocks. */
export function runStarts(order: readonly string[], marked: ReadonlySet<string>): string[] {
  return order.filter((id, index) => marked.has(id) && !marked.has(order[index - 1]!))
}

/** Where the editor draws its page with the narrow margin. */
const NARROW_PAGE = 640

export interface Marked {
  ids: string[]
  emoji: string
}

/**
 * A line in the margin beside each block, and the agent's picture beside the first of each run. A stylesheet, so that
 * the editor's own elements are left alone however often it draws them again.
 */
export function markStyles(note: string, order: readonly string[], agents: readonly Marked[]): string {
  const of = (id: string) => selector(note, id)
  return agents.flatMap(({ ids, emoji }) => {
    if (!ids.length) return []
    const starts = runStarts(order, new Set(ids))
    return [
      `${ids.map(of).join(",")}{position:relative}`,
      `${ids.map((id) => `${of(id)}::before`).join(",")}{content:"";position:absolute;left:-10px;top:2px;bottom:2px;width:3px;border-radius:2px;background:var(--accent);pointer-events:none}`,
      `${starts.map((id) => `${of(id)}::after`).join(",")}{content:${JSON.stringify(emoji)};position:absolute;left:-25px;top:2px;font-size:12px;line-height:18px;pointer-events:none}`,
      // The margin of a card, or of a narrow page, is too thin for the picture beside the line, so there it sits on it.
      `${starts.map((id) => `${of(id).replace(".human-note ", ".human-note .affine-edgeless-viewport ")}::after`).join(",")}{left:-16px}`,
      `@container viewport (width <= ${NARROW_PAGE}px){${starts.map((id) => `${of(id)}::after`).join(",")}{left:-16px}}`,
    ]
  }).join("\n")
}

/** What a change records for an agent whose chat has no name, and what a stop for all such chats is kept under. */
export const UNNAMED = "An agent"
export const UNNAMED_STOP = "@unnamed"

/** What a stop or a let-back is kept under. */
export const stopKey = (agent: string): string => (agent === UNNAMED ? UNNAMED_STOP : agent)

/** A stop for a chat with no name holds every such chat, so it says so. */
export const stopWords = (stop: string, named: (agent: string) => string): { stop: string; letBack: string; stopped: string } =>
  stop === UNNAMED_STOP
    ? { stop: "Stop unnamed agents", letBack: "Let unnamed agents back", stopped: "Agents without a name, and any they start, are stopped in this note." }
    : { stop: `Stop ${named(stop)}`, letBack: `Let ${named(stop)} back`, stopped: "It, and any agent it starts, is stopped in this note." }
