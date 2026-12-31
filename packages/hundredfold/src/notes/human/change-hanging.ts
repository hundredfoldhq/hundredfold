/**
 * What hangs on something a change added. Such a thing goes only if nothing of anybody else's hangs on it, and
 * both ways of undoing ask here. The rules are in `changes.ts`.
 */
import * as Y from "yjs"
import type { ChangeRecord, Path, ValueChange } from "./change-types.js"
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
const CELL = /^prop:cells\.([^.:]+):([^.]+)\./

const inLine = ({ axis, id }: { axis: Axis; id: string }, key: string): boolean =>
  key.startsWith(`prop:${axis}.${id}.`) || CELL.exec(key)?.[axis === "rows" ? 1 : 2] === id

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
 * The added thing whose making `change` is, which for a row or column is any change to it. A change that has
 * been net of several of its own keeps the path of the first.
 */
export function thingAt(things: Added[], { path, key }: ValueChange): Added | undefined {
  return things.find((thing) => {
    if (thing.kind === "line") return path.length === 1 && path[0] === thing.block && inLine(thing, key)
    return thing.made.path === path && thing.made.key === key
  })
}

const elementsOf = (blocks: Blocks, surface: string): Y.Map<Y.Map<unknown>> | null => {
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
function namedBy(element: Y.Map<unknown>, path: string[]): Naming[] {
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

/** A cell with words in it, in a row or column that is to go. */
function filled(blocks: Blocks, line: Thing & { kind: "line" }, excused: Excused): boolean {
  return [...(blocks.get(line.block)?.entries() ?? [])].some(([key, value]) => {
    const words = value instanceof Y.Text && value.length > 0
    return words && inLine(line, key) && !excused([line.block, key])
  })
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
  return new Set(
    things.filter((thing) => {
      return thing.kind === "line" ? filled(blocks, thing, excused) : named(blocks, names, thing, excused)
    }),
  )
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

function takeLine(blocks: Blocks, line: Thing & { kind: "line" }): void {
  const table = blocks.get(line.block)
  for (const key of [...(table?.keys() ?? [])]) if (inLine(line, key)) table?.delete(key)
}

/** Takes `thing` out, with everything that is only its own. A block is taken out by whoever keeps the tree. */
export function takeAway(blocks: Blocks, thing: Thing): void {
  if (thing.kind === "line") takeLine(blocks, thing)
  else if (thing.kind === "element") elementsOf(blocks, thing.block)?.delete(thing.id)
  else if (thing.kind === "node") membersOf(blocks, thing)?.delete(thing.id)
}
