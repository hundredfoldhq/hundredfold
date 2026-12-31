/**
 * Merges what a writer changed in one container, the page or a card, into the note as it is now: blocks changed in
 * place, new ones put where they were written, moved ones moved, and removed ones removed unless somebody has
 * written in them since.
 */
import type * as Y from "yjs"
import { align, type Item } from "./align.js"
import { changeBlock, type Changed, deltaFor, type MergeContext } from "./change.js"
import { makeBlock } from "./build.js"
import { type NoteRead, type ReadText, titleOf } from "./read.js"
import { childIds, flavourOf, idOf, tableShape, cellKey, textOf, type YBlock } from "./note.js"
import { writtenSince } from "./text-merge.js"
import { type Block, flatten, plain } from "./types.js"
import { entries } from "./ytext.js"

export interface Container {
  /** The ids of the cards that hold its top blocks now. */
  holders: () => string[]
  /** The card a block goes to when nothing says where, made if there is none. */
  lastHolder: () => string
}

type Flat = ReturnType<typeof flatten>

/** What a block says, apart from where it is and what it holds. */
function says(block: Block): unknown[] {
  switch (block.kind) {
    case "paragraph":
      return [block.type, block.text]
    case "list":
      return [block.type, block.text, block.checked]
    case "code":
      return [block.code, block.language]
    case "divider":
      return []
    case "table":
      return [block.rows]
    case "image":
      return [block.address, block.caption]
    case "file":
      return [block.address, block.name]
  }
}

const TEXT_KINDS = new Set(["paragraph", "list", "code"])

const wordsIn = (block: Block): string =>
  block.kind === "table" ? block.rows.flat().map(plain).join(" ") : plain(deltaFor(block) ?? [])

function item({ block, parent }: Flat[number]): Item {
  return {
    key: JSON.stringify([block.kind, ...says(block)]),
    family: TEXT_KINDS.has(block.kind) ? "text" : block.kind,
    // A heading's level or a list's style is changed in place. Only a change of this makes a new block.
    kind: block.kind,
    style: block.kind === "paragraph" || block.kind === "list" ? block.type : "",
    words: wordsIn(block),
    under: parent ? wordsIn(parent) : "",
  }
}

const numberChanged = (before: Block, after: Block): boolean =>
  before.kind === "list" && after.kind === "list" && before.order !== after.order

interface Merge {
  context: MergeContext
  container: Container
  old: Flat
  next: Flat
  pairs: Map<number, number>
  moved: Set<number>
  /** The stored block each new item is, once it has one. */
  ids: Map<number, string>
  /** For each new item, the index of the one above it, or -1. */
  parents: number[]
}

const present = (merge: Merge, id: string | undefined): id is string =>
  id !== undefined && merge.context.tree.parentOf(id) !== undefined

/** Changes the blocks the writer kept, where they are. */
function changeKept(merge: Merge): Set<number> {
  const gone = new Set<number>()
  for (const [j, i] of merge.pairs) {
    const [before, after] = [merge.old[i].block, merge.next[j].block]
    const differs = item(merge.old[i]).key !== item(merge.next[j]).key || numberChanged(before, after)
    const changed: Changed = changeBlock(merge.context, before, after, differs)
    if (changed === "gone") gone.add(j)
    else if (changed !== "make") merge.ids.set(j, changed.id)
  }
  return gone
}

/**
 * Whether the writer put it under something else, going by what was read and what was sent alone: what somebody
 * else has moved or taken out since is not the writer's doing.
 */
function reparented(merge: Merge, j: number): boolean {
  const was = merge.old[merge.pairs.get(j)!].parent
  const is = merge.parents[j]
  if (is < 0) return was !== null
  const before = merge.pairs.get(is)
  return before === undefined || merge.old[before].block !== was
}

/** A block near `j` that stays where it is, to put it beside. */
function stable(merge: Merge, j: number): string | undefined {
  for (let k = j + 1; k < merge.next.length; k++) {
    if (merge.parents[k] !== merge.parents[j] || !merge.pairs.has(k) || merge.moved.has(k)) continue
    const id = merge.ids.get(k)
    if (present(merge, id) && !reparented(merge, k)) return id
  }
  return undefined
}

function previous(merge: Merge, j: number): string | undefined {
  for (let k = j - 1; k >= 0; k--) {
    if (merge.parents[k] === merge.parents[j] && present(merge, merge.ids.get(k))) return merge.ids.get(k)
  }
  return undefined
}

/**
 * Up from a neighbour to the one that is directly under a wanted holder: a note can indent a block under another
 * where Markdown cannot say so. Nothing, if somebody has since moved the neighbour from under them all.
 */
function climb(merge: Merge, from: string, holders: Set<string>): string | undefined {
  for (let at = from; ; ) {
    const parent = merge.context.tree.parentOf(at)
    if (parent === undefined) return undefined
    if (holders.has(parent)) return at
    at = parent
  }
}

/** The nearest block written before `j` that still stands under a holder. */
function earlier(merge: Merge, j: number, holders: Set<string>): string | undefined {
  for (let k = j - 1; k >= 0; k--) {
    const id = merge.ids.get(k)
    const found = present(merge, id) ? climb(merge, id, holders) : undefined
    if (found !== undefined) return found
  }
  return undefined
}

/** Puts a block just after the one written before it, if that one is still under where it belongs. */
function follow(merge: Merge, id: string, holders: Set<string>, before: string | undefined, after: string | undefined): boolean {
  const { tree } = merge.context
  const up = before === undefined ? undefined : climb(merge, before, holders)
  if (up === undefined) return false
  // Between two that stand together, however deep, it goes there.
  const together = after !== undefined && tree.parentOf(after) === tree.parentOf(before!)
  tree.beside(id, together ? before! : up, "after")
  return true
}

/** The next block written after `j` that stays where it is, at whatever depth. */
function following(merge: Merge, j: number): string | undefined {
  for (let k = j + 1; k < merge.next.length; k++) {
    const id = merge.pairs.has(k) && !merge.moved.has(k) ? merge.ids.get(k) : undefined
    if (present(merge, id)) return id
  }
  return undefined
}

/**
 * A block whose holder somebody has taken out, or turned into another kind, goes just before what was written after
 * it, however deep that now stands, or else at the end: never above what took the holder's place.
 */
function orphan(merge: Merge, j: number, holders: Set<string>, after: string | undefined): void {
  const { tree } = merge.context
  const later = after ?? following(merge, j)
  if (later !== undefined && climb(merge, later, holders) !== undefined) tree.beside(merge.ids.get(j)!, later, "before")
  else tree.push(merge.ids.get(j)!, merge.container.lastHolder())
}

/** Puts a block beside a neighbour in what was written, or, with none, at the end of what it is under. */
function beside(merge: Merge, j: number, before: string | undefined, after: string | undefined): void {
  const { tree } = merge.context
  const id = merge.ids.get(j)!
  const above = merge.ids.get(merge.parents[j])
  const holders = new Set(above === undefined ? merge.container.holders() : [above])
  if (follow(merge, id, holders, before, after)) return
  if (above === undefined && merge.parents[j] >= 0) return orphan(merge, j, holders, after)
  const next = after === undefined ? undefined : climb(merge, after, holders)
  if (next !== undefined) return tree.beside(id, next, "before")
  // With nothing above it to go under, it follows whatever was written before it.
  const last = above === undefined ? earlier(merge, j, holders) : undefined
  if (last !== undefined) tree.beside(id, last, "after")
  else tree.push(id, above ?? merge.container.lastHolder())
}

function place(merge: Merge, j: number): void {
  const { tree } = merge.context
  const id = merge.ids.get(j)!
  const [before, after] = [previous(merge, j), stable(merge, j)]
  // Never under itself, whatever the two trees make of each other.
  if ([before ?? after, merge.ids.get(merge.parents[j])].some((other) => other !== undefined && tree.holds(id, other))) return
  tree.detach(id)
  beside(merge, j, before, after)
}

/** Puts in what is new and moves what was moved, in the order it was written, so what is above is there first. */
function arrange(merge: Merge, gone: Set<number>): void {
  merge.next.forEach(({ block }, j) => {
    if (gone.has(j)) return
    if (!merge.ids.has(j)) {
      const made = idOf(makeBlock(merge.context.tree.doc, block, merge.context.sources))
      merge.ids.set(j, made)
      // One that was read and has no block now was taken out by somebody since.
      const read = merge.pairs.get(j)
      if (read !== undefined) merge.context.broughtBack.push({ was: merge.old[read].block.id!, now: made })
      place(merge, j)
    } else if (merge.moved.has(j) || reparented(merge, j)) place(merge, j)
  })
}

/**
 * Whether somebody else has written in the block, or put something new under it, since it was read. `movedIn` counts
 * what was moved there from somewhere else too: a card goes with everything in it, a block leaves what is under it.
 */
export function touched(context: MergeContext, block: YBlock, movedIn = false): boolean {
  const { tree, read } = context
  const id = idOf(block)
  // Spaces alone are no words, and what was never shown, an empty line say, has no record to compare with.
  const written = (text: Y.Text | null, was: ReadText | undefined) => Boolean(text?.toString().trim()) && writtenSince(text, was)
  if (written(textOf(block), read.texts[id])) return true
  if (read.tables[id]) {
    const { rows, columns } = tableShape(block)
    const typed = (row: string, column: string) =>
      written(textOf(block, cellKey(row, column)), read.texts[`${id}#${row}:${column}`])
    if (rows.some((row) => columns.some((column) => typed(row, column)))) return true
  }
  return entries(childIds(block)).some((entry) => {
    if (!("value" in entry)) return false
    const was = read.listed[entry.value]
    if (!was) return true
    // Listed anew, it was moved there: it was read under something else.
    if (was[0] !== entry.id[0] || was[1] !== entry.id[1]) return movedIn
    const child = tree.block(entry.value)
    return child !== undefined && touched(context, child, movedIn)
  })
}

/** A block that says nothing, which Markdown does not show. */
function empty(block: YBlock): boolean {
  const flavour = flavourOf(block)
  if (flavour === "affine:image") return !block.get("prop:sourceId") && !block.get("prop:caption")
  if (flavour === "affine:table") return !tableShape(block).columns.length
  const quiet = flavour === "affine:paragraph" && (block.get("prop:type") ?? "text") === "text"
  return quiet && !textOf(block)?.toString().trim()
}

/**
 * Takes out the empty blocks under one that is going: the writer was never shown them, so they go with it. One
 * somebody has written in since is not empty any more.
 */
function clearEmpty(context: MergeContext, block: YBlock): void {
  for (const id of childIds(block).toArray()) {
    const child = context.tree.block(id)
    if (!child || !context.read.listed[id] || !empty(child)) continue
    clearEmpty(context, child)
    // What it still holds that has words takes its place.
    context.tree.remove(id)
  }
}

/** A caption or a file's name that somebody has changed since it was read. */
export function retitled(block: YBlock, read: NoteRead): boolean {
  const title = titleOf(block)
  return title !== null && title !== (read.titles[idOf(block)] ?? "")
}

/** Takes out what the writer removed, but for what somebody has written in since, which the writer is told of. */
function takeOut(merge: Merge): void {
  const { context } = merge
  const kept = new Set(merge.pairs.values())
  for (let i = merge.old.length - 1; i >= 0; i--) {
    if (kept.has(i)) continue
    const was = merge.old[i].block
    const block = context.tree.block(was.id!)
    if (!block) continue
    clearEmpty(context, block)
    if (retitled(block, context.read) || touched(context, block)) context.broughtBack.push({ was: was.id!, now: was.id! })
    else context.tree.remove(was.id!)
  }
}

/** Gives each block of what was read the stored block it was written from. */
export function claim(blocks: Block[], owners: Record<number, string>): Block[] {
  for (const { block } of flatten(blocks)) block.id = owners[block.line!]
  return blocks
}

/** `before` is what was read, claimed; `after` is what was sent. */
export function mergeBlocks(context: MergeContext, container: Container, before: Block[], after: Block[]): void {
  const old = flatten(before).filter(({ block }) => block.id !== undefined)
  const next = flatten(after)
  const index = new Map(next.map(({ block }, j) => [block, j]))
  const { pairs, moved } = align(old.map(item), next.map(item))
  const parents = next.map(({ parent }) => (parent ? index.get(parent)! : -1))
  const merge: Merge = { context, container, old, next, pairs, moved, parents, ids: new Map() }
  const gone = changeKept(merge)
  arrange(merge, gone)
  takeOut(merge)
}
