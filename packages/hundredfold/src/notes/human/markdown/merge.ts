/**
 * Merges what a writer changed in one container, the page or a card, into the note as it is now: blocks changed in
 * place, new ones put where they were written, moved ones moved, and removed ones removed. What cannot be told
 * loses nothing: a block with nowhere to go stays where it is, one somebody has written in since stays with all that
 * is under it, and a file stays while what was sent has its address.
 */
import type * as Y from "yjs"
import { appLine } from "../../../shared/gateway-events.js"
import { isRemotePicture } from "./addresses.js"
import { align, RewrittenTooMuch, type Item } from "./align.js"
import { changeBlock, type Changed, deltaFor, type MergeContext } from "./change.js"
import { FLAVOURS, makeBlock } from "./build.js"
import { turnedInto } from "./find-copy.js"
import { listings, type NoteRead, type ReadText, titleOf } from "./read.js"
import { addressOf, blocksOf, childIds, flavourOf, idOf, sourceOf, tableShape, cellKey, textOf, type YBlock } from "./note.js"
import { writtenSince } from "./text-merge.js"
import type { Tree } from "./tree.js"
import { type Block, flatten, plain, shows } from "./types.js"
import { entries } from "./ytext.js"

export interface Container {
  /** The ids of the cards that hold its top blocks now. */
  holders: () => string[]
  /** The card a block goes to when nothing says where, made if there is none. */
  lastHolder: () => string
}

type Flat = ReturnType<typeof flatten>

const NO_SIZE = "[0,0,0,0]"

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
    case "app":
      return [block.app, block.path, block.part]
  }
}

const TEXT_KINDS = new Set(["paragraph", "list", "code"])

function wordsIn(block: Block): string {
  if (block.kind === "app") return appLine(block)
  return block.kind === "table" ? block.rows.flat().map(plain).join(" ") : plain(deltaFor(block) ?? [])
}

/** What can be one block that changed. A file or picture is only ever the one at its address, and an app the one app. */
function family(block: Block): string {
  if (TEXT_KINDS.has(block.kind)) return "text"
  if (block.kind === "app") return `app ${block.app}`
  return "address" in block ? `${block.kind} ${block.address}` : block.kind
}

function item({ block, parent }: Flat[number]): Item {
  return {
    key: JSON.stringify([block.kind, ...says(block)]),
    family: family(block),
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
  rewritten: Set<number>
  /** The stored block each new item is, once it has one. */
  ids: Map<number, string>
  /** For each new item, the index of the one above it, or -1. */
  parents: number[]
  /** The blocks that nobody had moved before this merge began. */
  settled: Set<string>
}

/**
 * A block rewritten from end to end is taken for the same one so that what is being typed in it stays. Where somebody
 * has taken it out or turned it, and the new words were not written in its place, they are only new.
 */
function partRewritten(merge: Merge): void {
  for (const j of merge.rewritten) {
    const { id } = merge.old[merge.pairs.get(j)!].block
    if (merge.context.tree.block(id!) || !(merge.moved.has(j) || reparented(merge, j))) continue
    merge.pairs.delete(j)
    merge.moved.delete(j)
  }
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

/** What somebody has turned the block of line `k` into, `anywhere` or only in its place. */
function turnedFor(merge: Merge, k: number, anywhere: boolean): string | undefined {
  const i = merge.pairs.get(k)
  if (i === undefined) return undefined
  const { block, parent } = merge.old[i]
  const { read, since, tree } = merge.context
  // With what held it gone, its list is too, and nothing says that it was moved.
  const lifted = parent?.id !== undefined && !tree.block(parent.id)
  const from = { gone: block.id!, flavour: FLAVOURS[block.kind] }
  return turnedInto(since, read.texts[block.id!]?.text ?? "", from, anywhere || lifted)
}

/** The block that a line may be placed by, for the line `k`: its own, or what somebody has turned that into. */
function standing(merge: Merge, k: number, anywhere: boolean): string | undefined {
  const id = merge.ids.get(k)
  if (present(merge, id)) return id
  // What the writer moved is not where the block it was turned into still stands.
  return merge.moved.has(k) || (merge.pairs.has(k) && reparented(merge, k)) ? undefined : turnedFor(merge, k, anywhere)
}

/** Whether it, and all it is under, are still listed where they were read. */
function listedAsRead({ tree, read }: MergeContext, now: NoteRead["listed"], id: string): boolean {
  for (let at = id; ; ) {
    const [parent, was, is] = [tree.parentOf(at), read.listed[at], now[at]]
    if (parent === undefined || was === undefined) return true
    if (is[0] !== was[0] || is[1] !== was[1]) return false
    at = parent
  }
}

/**
 * The blocks read that nobody has moved since, taken before this merge moves any: those listed where they were, and,
 * where that cannot be looked up as they or their holder went, those whose holder nobody had moved.
 */
function unmoved(context: MergeContext, old: Flat): Set<string> {
  const { tree } = context
  const now = listings(tree.doc)
  const found = new Set<string>()
  // A holder comes before what it holds.
  for (const { block, parent } of old) {
    const looked = tree.block(block.id!) && (parent?.id === undefined || tree.block(parent.id))
    const still = looked ? listedAsRead(context, now, block.id!) : parent?.id === undefined || found.has(parent.id)
    if (still) found.add(block.id!)
  }
  return found
}

/**
 * The next line written after `j` that neither the writer nor anybody else has moved, at whatever depth, and not inside
 * the block for `j`. One that somebody has moved would take what is put before it along.
 */
function following(merge: Merge, j: number): string | undefined {
  const moving = merge.ids.get(j)!
  for (let k = j + 1; k < merge.next.length; k++) {
    if (!merge.pairs.has(k) || merge.moved.has(k) || reparented(merge, k) || !stillThere(merge, k)) continue
    const id = standing(merge, k, false)
    if (id !== undefined && !merge.context.tree.holds(moving, id)) return id
  }
  return undefined
}

/** Whether nobody had moved what line `k` was read from. This merge may since have turned it into a new block. */
const stillThere = (merge: Merge, k: number): boolean => merge.settled.has(merge.old[merge.pairs.get(k)!].block.id!)

/** Whether somebody has moved the line since it was read, and this merge has not put it where it was written. */
const dragged = (merge: Merge, k: number): boolean =>
  merge.pairs.has(k) && !merge.moved.has(k) && !reparented(merge, k) && !stillThere(merge, k)

/** A move to make once the block has left where it is. */
type Move = () => unknown

/** What a block that is being placed may go by. */
interface Around {
  /** The block it was written under, where that is there. */
  above: string | undefined
  /** What it is put directly under: that block, or the cards of its container. */
  holders: Set<string>
  /** The next line that stays where it is. */
  next: string | undefined
}

/** The move that puts it after the line `k`, if that line can be gone by. */
function behind(merge: Merge, j: number, k: number, isNew: boolean, { above, holders, next }: Around): Move | undefined {
  const { tree } = merge.context
  const id = merge.ids.get(j)!
  // Other words written in a line's place do not follow what it was turned into: only where that has not been moved.
  const line = standing(merge, k, isNew && !(k === j && merge.rewritten.has(j)))
  if (line === undefined || tree.holds(id, line)) return undefined
  if (line === above) return () => tree.insert(id, above, 0)
  // A block that is there already does not follow one somebody else has dragged away: that one is no landmark.
  if (!isNew && above === undefined && dragged(merge, k)) return undefined
  const beside = climb(merge, line, holders)
  return beside === undefined ? undefined : between(tree, id, { line, beside, next })
}

/** Just after the line, or, between two that stand together, however deep, there. */
function between(tree: Tree, id: string, { line, beside, next }: { line: string; beside: string; next?: string }): Move {
  const holder = next === undefined ? undefined : tree.parentOf(next)
  if (holder !== undefined && holder === tree.parentOf(line)) return () => tree.beside(id, line, "after")
  if (next !== undefined && holder === line) return () => tree.beside(id, next, "before")
  return () => tree.beside(id, beside, "after")
}

/**
 * Where it goes when nothing written before it is there: before what comes after. With neither, what is new or written
 * first goes first; where nothing at all was read, the text is only added, after what is there.
 */
function unled(merge: Merge, j: number, isNew: boolean, { above, holders, next }: Around): Move | null {
  const { tree } = merge.context
  const id = merge.ids.get(j)!
  const later = next === undefined ? undefined : climb(merge, next, holders)
  if (later !== undefined) return () => tree.beside(id, later, "before")
  if (!isNew && j > 0) return null
  const [first] = holders
  if (first !== undefined && merge.old.length) return () => tree.insert(id, first, 0)
  return () => tree.push(id, above ?? merge.container.lastHolder())
}

/** The block for a line that can hold others, where there is one. Wherever the writer moved it, what is under it is. */
function holding(merge: Merge, k: number): string | undefined {
  const own = merge.ids.get(k)
  const id = present(merge, own) ? own : turnedFor(merge, k, true)
  const block = id === undefined ? undefined : merge.context.tree.block(id)
  return block && flavourOf(block) !== FLAVOURS.code ? id : undefined
}

/**
 * The block that `j` was written under, as what somebody may have turned it into. Where that has gone, what is new goes
 * under the nearest one over it that is there.
 */
function over(merge: Merge, j: number, isNew: boolean): string | undefined {
  let up = merge.parents[j]
  while (isNew && up >= 0 && holding(merge, up) === undefined) up = merge.parents[up]
  return up < 0 ? undefined : holding(merge, up)
}

/** Where the block written as `j` goes, or nothing when it has nowhere to. */
function spot(merge: Merge, j: number, isNew: boolean): Move | null {
  const { tree } = merge.context
  const id = merge.ids.get(j)!
  const above = over(merge, j, isNew)
  // What it was put under is now inside it or, for a block that is there already, has gone.
  if (above === undefined ? !isNew && merge.parents[j] >= 0 : tree.holds(id, above)) return null
  const holders = new Set(above === undefined ? merge.container.holders() : [above])
  const around = { above, holders, next: following(merge, j) }
  // From the line itself: one put back goes after what somebody turned it into.
  for (let k = j; k >= 0; k--) {
    const move = behind(merge, j, k, isNew, around)
    if (move) return move
  }
  return unled(merge, j, isNew, around)
}

/**
 * Puts a block after the nearest earlier line still there, under what it was written under, and never at the end of
 * the note unless that is where that line is. A new block always has somewhere to go. One that is there already and
 * has not stays where it is.
 */
function place(merge: Merge, j: number, isNew: boolean): void {
  const move = spot(merge, j, isNew)
  if (!move) return
  merge.context.tree.detach(merge.ids.get(j)!)
  move()
  unsize(merge.context.tree.block(merge.ids.get(j)!)!)
}

/**
 * In a card or on the page a block has no size on the canvas, and the repair goes by that. One somebody had dragged
 * onto the canvas since it was read has the one it had there.
 */
function unsize(block: YBlock): void {
  if (block.has("prop:xywh") && block.get("prop:xywh") !== NO_SIZE) block.set("prop:xywh", NO_SIZE)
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
      place(merge, j, true)
      // One rewritten from end to end goes where a new one would.
    } else if (merge.moved.has(j) || reparented(merge, j)) place(merge, j, merge.rewritten.has(j))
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
  const written = (text: Y.Text | null, was: ReadText | undefined) => !!text && shows(text.toDelta()) && writtenSince(text, was)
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
  return quiet && !shows(textOf(block)?.toDelta() ?? [])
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

/** The address of a file or picture, or nothing for any other block and for one with no source. */
const addressIn = (context: MergeContext, block: YBlock): string =>
  titleOf(block) === null ? "" : addressOf(block, context.files)

/**
 * Whether it is the block a file or picture of the note's own has to stay as, so that what is stored is not lost: what
 * was sent has its address, and no other picture or file of its source will stand in the note. `going` are those on
 * their way out, which do not count. A picture from the internet has nothing stored.
 */
export function needed(context: MergeContext, block: YBlock, going: Set<string>): boolean {
  const source = titleOf(block) === null ? "" : sourceOf(block)
  if (!source || isRemotePicture(source) || !context.mentioned(context.files.fileAddress(source))) return false
  const stands = (other: YBlock) => other !== block && !going.has(idOf(other)) && titleOf(other) !== null && sourceOf(other) === source
  return ![...blocksOf(context.tree.doc).values()].some(stands)
}

/** Takes a block out, and says so where it was a file or a picture. */
export function drop(context: MergeContext, block: YBlock): void {
  const address = addressIn(context, block)
  if (address) context.removed.push({ id: idOf(block), address, title: titleOf(block)! })
  context.tree.remove(idOf(block))
}

/**
 * Takes out what the writer removed. One somebody has written in since, or the last block of a file still named in
 * what was sent, stays with everything under it, and the writer is told.
 */
function takeOut(merge: Merge): void {
  const { context } = merge
  const { tree, read } = context
  const paired = new Set(merge.pairs.values())
  const removed = merge.old.flatMap(({ block }, i) => (!paired.has(i) && tree.block(block.id!) ? [block.id!] : []))
  const written = (block: YBlock) => retitled(block, read) || touched(context, block)
  const kept = removed.filter((id) => written(tree.block(id)!))
  const under = (id: string) => kept.some((other) => tree.holds(other, id))
  const going = new Set<string>()
  for (const id of removed) {
    if (under(id)) continue
    if (needed(context, tree.block(id)!, going)) kept.push(id)
    else going.add(id)
  }
  // All decided before any is taken out, so that what is under a kept one is all still there.
  const stays = new Set(removed.filter(under))
  for (const id of removed.reverse()) {
    if (stays.has(id)) context.broughtBack.push({ was: id, now: id })
    // An empty one that was moved under another has gone with that one already.
    else if (tree.block(id)) {
      clearEmpty(context, tree.block(id)!)
      drop(context, tree.block(id)!)
    }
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
  const { pairs, moved, rewritten, guessed } = align(old.map(item), next.map(item))
  if (guessed) throw new RewrittenTooMuch()
  const parents = next.map(({ parent }) => (parent ? index.get(parent)! : -1))
  const settled = unmoved(context, old)
  const merge: Merge = { context, container, old, next, pairs, moved, rewritten, parents, ids: new Map(), settled }
  partRewritten(merge)
  const gone = changeKept(merge)
  arrange(merge, gone)
  context.leaving.push(() => takeOut(merge))
}
