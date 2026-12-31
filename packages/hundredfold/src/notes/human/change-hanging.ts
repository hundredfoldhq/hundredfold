/**
 * What hangs on something a change added. Such a thing goes only if nothing of anybody else's hangs on it, and
 * both ways of undoing ask here. The rules are in `changes.ts`.
 */
import * as Y from "yjs"
import type { ChangeRecord, Path, Snap, ValueChange } from "./change-types.js"
import { flavourOf, type Blocks } from "./change-tree.js"

type Axis = "rows" | "columns"

/** Something inside a block that other things can hang on. A whole block is another. */
export type Thing =
  | { kind: "block" | "element"; block: string; id: string }
  /** A mind map's entry for one of its nodes. */
  | { kind: "node"; block: string; mindmap: string; id: string }
  /** A table's row or column. */
  | { kind: "line"; block: string; axis: Axis; id: string }

/** A thing inside a block that a change added, and where the change made it. */
export type Added = Exclude<Thing, { kind: "block" }> & { made: ValueChange }

/** Where the canvas keeps its elements, inside its one block. */
const ELEMENTS = ["prop:elements", "value"]
const LINE = /^prop:(rows|columns)\.([^.]+)\.(?:rowId|columnId)$/
const OF_LINE = /^prop:(rows|columns)\.([^.]+)\./
const CELL = /^prop:cells\.([^.:]+):([^.]+)\./

const lineName = ({ axis, id }: { axis: Axis; id: string }): string => `${axis} ${id}`

/** The rows and columns that a key of a table's block is part of. */
export function linesOf(key: string): string[] {
  const own = OF_LINE.exec(key)
  if (own) return [`${own[1]} ${own[2]}`]
  const cell = CELL.exec(key)
  return cell ? [`rows ${cell[1]}`, `columns ${cell[2]}`] : []
}

function thingMade({ path, key, before, after }: ValueChange): Thing | null {
  if (before || !after) return null
  const [block, ...within] = path as string[]
  const line = !within.length && LINE.exec(key)
  if (line) return { kind: "line", block, axis: line[1] as Axis, id: line[2] }
  if (within[0] !== ELEMENTS[0] || within[1] !== ELEMENTS[1]) return null
  if (within.length === 2) return { kind: "element", block, id: key }
  const node = within.length === 4 && within[3] === "children"
  return node ? { kind: "node", block, mindmap: within[2], id: key } : null
}

/** What `record` added inside blocks that were there before it: by the first thing it did with each key. */
export function addedThings(record: ChangeRecord): Added[] {
  const whole = new Set(record.steps.flatMap((step) => step.added.map((block) => block.id)))
  const first = new Map<string, ValueChange>()
  for (const change of record.steps.flatMap((step) => step.values)) {
    const name = JSON.stringify([change.path, change.key])
    if (!first.has(name)) first.set(name, change)
  }
  return [...first.values()].flatMap((made): Added[] => {
    const thing = thingMade(made)
    return thing && thing.kind !== "block" && !whole.has(thing.block) ? [{ ...thing, made }] : []
  })
}

/**
 * Answers for a change with the added thing whose making it is, which for a row or column is any change to it. A
 * change that has been net of several of its own keeps the path of the first.
 */
export function thingFinder(things: Added[]): (change: ValueChange) => Added | undefined {
  const lines = new Map<string, Added>()
  const made = new Map<Path, Map<string, Added>>()
  for (const thing of things) {
    if (thing.kind === "line") lines.set(`${thing.block} ${lineName(thing)}`, thing)
    else made.set(thing.made.path, (made.get(thing.made.path) ?? new Map()).set(thing.made.key, thing))
  }
  return ({ path, key }) => {
    const inside = path.length === 1 ? linesOf(key).flatMap((line) => lines.get(`${path[0]} ${line}`) ?? []) : []
    return inside[0] ?? made.get(path)?.get(key)
  }
}

/** The canvas element that the entry at `path` and `key` is part of, or null. */
const elementAt = (path: Path): string | null =>
  path.length > 3 && path[1] === ELEMENTS[0] && path[2] === ELEMENTS[1] ? JSON.stringify([path[0], path[3]]) : null

/** What a change did inside the canvas elements it added itself, after adding them. */
export interface Finishing {
  /** Whether `change` is part of finishing one. An entry of its list of members is a thing of its own. */
  is(change: ValueChange): boolean
  /** The element `thing` as the whole change left it: a shape is added with no size, and gets it when the drag ends. */
  finished(thing: Pick<Added, "block" | "id" | "made">): Snap | undefined
}

/** `snap` with the entry at `keys` as `after`, or without it. */
function withEntry(snap: Snap | undefined, [key, ...rest]: string[], after: Snap | undefined): Snap | undefined {
  if (snap?.kind !== "map") return snap
  const held = snap.entries.find(([name]) => name === key)?.[1]
  const value = rest.length ? withEntry(held, rest, after) : after
  const others = snap.entries.filter(([name]) => name !== key)
  return { kind: "map", entries: value ? [...others, [key, value]] : others }
}

export function finishingOf(record: ChangeRecord, things: Added[]): Finishing {
  const inside = new Map<string, ValueChange[]>()
  for (const { kind, block, id } of things) if (kind === "element") inside.set(JSON.stringify([block, id]), [])
  for (const change of inside.size ? record.steps.flatMap((step) => step.values) : []) {
    inside.get(elementAt(change.path) ?? "")?.push(change)
  }
  return {
    is: ({ path }) => inside.has(elementAt(path) ?? "") && path[4] !== "children",
    finished: ({ block, id, made }) =>
      (inside.get(JSON.stringify([block, id])) ?? []).reduce<Snap | undefined>(
        (snap, { path, key, after }) => withEntry(snap, [...(path.slice(4) as string[]), key], after),
        made.after,
      ),
  }
}

export const elementsOf = (blocks: Blocks, surface: string): Y.Map<Y.Map<unknown>> | null => {
  const boxed = blocks.get(surface)?.get(ELEMENTS[0])
  const value = boxed instanceof Y.Map ? boxed.get(ELEMENTS[1]) : null
  return value instanceof Y.Map ? (value as Y.Map<Y.Map<unknown>>) : null
}

/** One naming of a block or element by another, and where it is written. */
interface Naming {
  name: unknown
  /** A mind map node naming the one it hangs under. */
  parent?: true
  path: Path
}

/** A connector names its two ends, a group and a mind map their members, and a mind map node its parent. */
export function namedBy(element: Y.Map<unknown>, path: string[]): Naming[] {
  const ends = ["source", "target"].map((end): Naming => {
    return { name: (element.get(end) as { id?: unknown } | undefined)?.id, path: [...path, end] as unknown as Path }
  })
  const members = element.get("children")
  if (!(members instanceof Y.Map)) return ends
  const named = [...members.entries()].flatMap(([member, detail]): Naming[] => {
    const at = [...path, "children", member] as unknown as Path
    const above = (detail as { parent?: unknown } | null)?.parent
    return [{ name: member, path: at }, { name: above, parent: true, path: at }]
  })
  return [...ends, ...named]
}

/** By the name, every naming on any canvas. */
function namings(blocks: Blocks): Map<unknown, Naming[]> {
  const all = [...blocks.keys()].flatMap((surface) => {
    const elements = [...(elementsOf(blocks, surface)?.entries() ?? [])]
    return elements.flatMap(([id, element]) => namedBy(element, [surface, ...ELEMENTS, id]))
  })
  const byName = new Map<unknown, Naming[]>()
  for (const naming of all) {
    const list = byName.get(naming.name)
    if (list) list.push(naming)
    else byName.set(naming.name, [naming])
  }
  return byName
}

/** Whether what `at` names is one to overlook: it goes with what is being undone. */
export type Excused = (at: Path) => boolean

/** The row and the column of each cell of a table that has words in it. */
function filled(blocks: Blocks, table: string, excused: Excused = () => false): string[][] {
  const words = [...(blocks.get(table)?.entries() ?? [])].filter(([key, value]) => {
    return value instanceof Y.Text && value.length > 0 && !excused([table, key])
  })
  return words.map(([key]) => linesOf(key))
}

const membersOf = (blocks: Blocks, { block, mindmap }: Thing & { kind: "node" }): Y.Map<unknown> | null => {
  const members = elementsOf(blocks, block)?.get(mindmap)?.get("children")
  return members instanceof Y.Map ? members : null
}

/** Whether anything on a canvas names the block, element or node that `thing` is. */
function named(blocks: Blocks, names: Map<unknown, Naming[]>, thing: Thing, excused: Excused): boolean {
  // One that is not there has nothing to keep.
  if (thing.kind === "element" && !elementsOf(blocks, thing.block)?.has(thing.id)) return false
  if (thing.kind === "node" && !membersOf(blocks, thing)?.has(thing.id)) return false
  if (thing.kind === "block" && !blocks.has(thing.id)) return false
  return (names.get(thing.id) ?? []).some(({ parent, path }) => {
    if (excused(path)) return false
    // Only a child hangs on a node: being listed in its mind map is what the node is.
    return thing.kind !== "node" || (!!parent && path[3] === thing.mindmap)
  })
}

/** Which of `things` something hangs on, so that they have to stay. */
export function hanging<T extends Thing>(blocks: Blocks, things: T[], excused: Excused = () => false): Set<T> {
  if (!things.length) return new Set()
  const names = namings(blocks)
  // Each table is read once, however many of its rows are asked about.
  const tables = new Map<string, Set<string>>()
  const words = (table: string): Set<string> => {
    const found = tables.get(table) ?? new Set(filled(blocks, table, excused).flat())
    tables.set(table, found)
    return found
  }
  return new Set(
    things.filter((thing) => {
      if (thing.kind === "line") return words(thing.block).has(lineName(thing))
      return named(blocks, names, thing, excused)
    }),
  )
}

/**
 * The rows and columns among `things` that `record` itself took out again, and that have words in them by now which
 * would be seen, with the changes that took out what each is made of: its own settings, and its cells where the other
 * line is there. Words in a cell whose other line somebody else has taken out bring nothing back.
 */
export function linesToReturn(
  blocks: Blocks,
  record: ChangeRecord,
  things: Added[],
): { lines: Added[]; taken: ValueChange[] } {
  const there = (table: string, key: string): boolean => !!blocks.get(table)?.has(key)
  const last = new Map<string, ValueChange>()
  const missing = things.filter((thing) => thing.kind === "line" && !there(thing.block, thing.made.key))
  const filledAgain = [...hanging(blocks, missing)]
  if (!filledAgain.length) return { lines: [], taken: [] }
  for (const change of record.steps.flatMap((step) => step.values)) {
    if (change.path.length === 1) last.set(`${change.path[0]} ${change.key}`, change)
  }
  // One that somebody else took out stays out.
  const own = filledAgain.filter(({ block, made }) => !last.get(`${block} ${made.key}`)?.after)
  const nameOf = (thing: Added): string => (thing.kind === "line" ? `${thing.block} ${lineName(thing)}` : "")
  const back = new Set(own.map(nameOf))
  const standing = (table: string, line: string): boolean => {
    const [axis, id] = line.split(" ")
    return back.has(`${table} ${line}`) || there(table, `prop:${axis}.${id}.${axis === "rows" ? "rowId" : "columnId"}`)
  }
  const seen = [...new Set(own.map(({ block }) => block))].flatMap((table) => {
    const cells = filled(blocks, table).filter((of) => of.every((line) => standing(table, line)))
    return cells.flat().map((line) => `${table} ${line}`)
  })
  const inView = new Set(seen)
  for (const name of back) if (!inView.has(name)) back.delete(name)
  const lines = own.filter((thing) => back.has(nameOf(thing)))
  const taken = [...last.values()].filter(({ path: [table], key, before, after }) => {
    const of = linesOf(key)
    if (!before || after || there(table, key) || !of.some((line) => back.has(`${table} ${line}`))) return false
    return of.every((line) => standing(table, line))
  })
  return { lines, taken }
}

/**
 * A frame takes in whatever lies inside it by itself, so being in one is no reason to keep something: what goes
 * is taken off the frame's list.
 */
export function unframe(blocks: Blocks, ids: string[]): void {
  if (!ids.length) return
  for (const block of blocks.values()) {
    if (flavourOf(block) !== "affine:frame") continue
    const held = block.get("prop:childElementIds")
    if (held instanceof Y.Map) for (const id of ids) held.delete(id)
  }
}

/** Takes every row and column among `things` out in one reading of each table. */
function takeLines(blocks: Blocks, things: Thing[]): void {
  const going = new Map<string, Set<string>>()
  for (const thing of things) {
    if (thing.kind === "line") going.set(thing.block, (going.get(thing.block) ?? new Set()).add(lineName(thing)))
  }
  for (const [id, lines] of going) {
    const table = blocks.get(id)
    const keys = [...(table?.keys() ?? [])].filter((key) => linesOf(key).some((line) => lines.has(line)))
    for (const key of keys) table?.delete(key)
  }
}

/** Takes `things` out, each with everything that is only its own. A block is taken out by whoever keeps the tree. */
export function takeAway(blocks: Blocks, things: Thing[]): void {
  takeLines(blocks, things)
  for (const thing of things) {
    if (thing.kind === "element") elementsOf(blocks, thing.block)?.delete(thing.id)
    if (thing.kind === "node") membersOf(blocks, thing)?.delete(thing.id)
  }
}
