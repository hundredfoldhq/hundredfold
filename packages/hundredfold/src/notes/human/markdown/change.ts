/** One block's change, made to the block the writer read, wherever it is now. */
import * as Y from "yjs"
import { addBlock, FLAVOURS, type Sources } from "./build.js"
import { blocksOf, childIds, flavourOf, idOf, textOf, type YBlock } from "./note.js"
import type { NoteRead, ReadText } from "./read.js"
import { mergeTable } from "./table-merge.js"
import { type Copy, mergeString, mergeText, takeCopy, type Target, target } from "./text-merge.js"
import { type Block, type Delta, plain, sameMarks } from "./types.js"
import type { Tree } from "./tree.js"
import { idRuns, unitKeys } from "./ytext.js"

export interface MergeContext {
  tree: Tree
  read: NoteRead
  sources: Sources
  /** Texts added since the read: where characters that are gone may have been copied to. */
  elsewhere: Copy[]
}

/** The words of a block that has them, as formatted text. */
export function deltaFor(block: Block): Delta | null {
  if (block.kind === "paragraph" || block.kind === "list") return block.text
  return block.kind === "code" ? (block.code ? [{ insert: block.code }] : []) : null
}

export const sameDelta = (a: Delta, b: Delta): boolean =>
  plain(a) === plain(b) && a.length === b.length && a.every((run, i) => sameMarks(run.attributes, b[i].attributes))

/** The text a block turns into starts with the same characters, so they keep the ids they were read by. */
function turnedText(block: YBlock, plainOnly: boolean): { text: Y.Text; keys: string[] } {
  const old = textOf(block) ?? new Y.Text()
  const keys = old.doc ? unitKeys(idRuns(old)) : []
  return { text: plainOnly ? new Y.Text(old.toString()) : old.clone(), keys }
}

/**
 * A change of kind the editor cannot make in place: a new block takes the old one's place, as the editor's own
 * transforms do, with a copy of its words and its children.
 */
function turn(context: MergeContext, block: YBlock, after: Block): { block: YBlock; keys: string[] } {
  const { tree } = context
  const { text, keys } = turnedText(block, after.kind === "code")
  const made = addBlock(tree.doc, FLAVOURS[after.kind], defaults(after))
  made.set("prop:text", text)
  const [was, is] = [idOf(block), idOf(made)]
  // Code holds no blocks, so what was under it follows it.
  if (after.kind !== "code") {
    for (const child of childIds(block).toArray()) {
      tree.detach(child)
      tree.push(child, is)
    }
  }
  tree.beside(is, was, "after")
  tree.remove(was)
  return { block: made, keys }
}

function defaults(after: Block): Record<string, unknown> {
  if (after.kind === "list") {
    return { "prop:type": after.type, "prop:checked": after.checked, "prop:order": after.order, "prop:collapsed": false }
  }
  if (after.kind === "code") return { "prop:language": after.language, "prop:wrap": false, "prop:caption": "" }
  return { "prop:type": after.kind === "paragraph" ? after.type : "text", "prop:collapsed": false }
}

type Put = (key: string, was: unknown, is: unknown) => void

/** For each kind of block, the properties Markdown says, apart from its words. */
const PROPS: { [K in Block["kind"]]?: (set: Put, before: Block & { kind: K }, after: Block & { kind: K }) => void } = {
  paragraph: (set, before, after) => set("prop:type", before.type, after.type),
  list: (set, before, after) => {
    set("prop:type", before.type, after.type)
    set("prop:checked", before.checked, after.checked)
    set("prop:order", before.order, after.order)
  },
  code: (set, before, after) => set("prop:language", before.language, after.language),
}

/** A caption or a file's name, which somebody else may have changed too. */
const TITLES: Partial<Record<Block["kind"], [string, "caption" | "name"]>> = {
  image: ["prop:caption", "caption"],
  file: ["prop:name", "name"],
}

function retitle(context: MergeContext, block: YBlock, before: Block, after: Block): void {
  const title = TITLES[before.kind]
  if (!title || !("address" in before) || !("address" in after)) return
  const [key, field] = title
  const [was, is] = [before, after].map((side) => String((side as unknown as Record<string, unknown>)[field]))
  if (was !== is) block.set(key, mergeString(was, String(block.get(key) ?? ""), is))
  if (before.address !== after.address) block.set("prop:sourceId", context.sources.sourceOf(after.address))
}

/** Properties the writer changed, and only those: one that somebody else changed meanwhile stays. */
function setProps(context: MergeContext, block: YBlock, before: Block, after: Block): void {
  const set: Put = (key, was, is) => {
    if (was !== is) block.set(key, is)
  }
  const props = PROPS[before.kind] as ((set: Put, before: Block, after: Block) => void) | undefined
  props?.(set, before, after)
  retitle(context, block, before, after)
}

function words(context: MergeContext, into: Target, read: ReadText, before: Block, after: Block): void {
  const [was, is] = [deltaFor(before), deltaFor(after)]
  if (was && is && !sameDelta(was, is)) {
    mergeText({ before: was, after: is, read, into, elsewhere: context.elsewhere })
  }
}

function table(context: MergeContext, id: string, block: YBlock, before: Block, after: Block): void {
  const shape = context.read.tables[id]
  if (before.kind !== "table" || after.kind !== "table" || !shape) return
  mergeTable({ block, before: before.rows, after: after.rows, shape, read: context.read, id })
}

/** Where a block that is gone had its words copied to, by a change of kind or a join. */
function copyOf(context: MergeContext, read: ReadText | undefined): Copy | null {
  if (!read?.text) return null
  // Looked for without being taken: the merge of the words takes it.
  return context.elsewhere.find((copy) => takeCopy({ ...copy, fresh: [...copy.fresh] }, read.text) >= 0) ?? null
}

/** The block's id now; "gone" when there is nothing to do; "make" when the writer's words need a block again. */
export type Changed = { id: string } | "gone" | "make"

function changeGone(context: MergeContext, id: string, before: Block, after: Block, differs: boolean): Changed {
  if (!differs) return "gone"
  const read = context.read.texts[id]
  const copy = copyOf(context, read)
  const [was, is] = [deltaFor(before), deltaFor(after)]
  if (!was || !is) return "make"
  // Somebody has turned it into another kind, or joined it on. The words change where they are now.
  if (!copy) return sameDelta(was, is) ? "gone" : "make"
  words(context, target(copy.text, []), read!, before, after)
  return "gone"
}

/** Changes a block that is there, turning it into another kind first where that is what was written. */
function changeFound(context: MergeContext, found: YBlock, before: Block, after: Block): YBlock {
  const id = before.id!
  const turned = before.kind === after.kind ? null : turn(context, found, after)
  const block = turned?.block ?? found
  if (!turned) setProps(context, block, before, after)
  const text = textOf(block)
  const read = context.read.texts[id]
  if (text && read) words(context, target(text, turned?.keys), read, before, after)
  return block
}

export function changeBlock(context: MergeContext, before: Block, after: Block, differs: boolean): Changed {
  const id = before.id!
  const found = blocksOf(context.tree.doc).get(id)
  if (!found || flavourOf(found) !== FLAVOURS[before.kind]) return changeGone(context, id, before, after, differs)
  if (!differs) return { id }
  if (before.kind !== "table") return { id: idOf(changeFound(context, found, before, after)) }
  table(context, id, found, before, after)
  return { id }
}
