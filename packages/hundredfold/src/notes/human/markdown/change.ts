/** One block's change, made to the block the writer read, wherever it is now. */
import * as Y from "yjs"
import type { AppPlace } from "../../../shared/gateway-events.js"
import { addBlock, FLAVOURS, type Sources } from "./build.js"
import { findCopy, type Since } from "./find-copy.js"
import { blocksOf, childIds, type FileAddresses, flavourOf, idOf, textOf, type YBlock } from "./note.js"
import type { NoteRead, ReadText } from "./read.js"
import { mergeTable } from "./table-merge.js"
import { mergeString, mergeText, type Target, target } from "./text-merge.js"
import { type Block, type Delta, plain, sameMarks } from "./types.js"
import type { Tree } from "./tree.js"
import { writeInline } from "./write-inline.js"
import { idRuns, unitKeys } from "./ytext.js"

/**
 * Where a note could not be left as the writer had it, so as to lose nothing: words they changed whose place somebody
 * had taken out are put back, and what they removed that somebody had written in stays, and then `was` and `now` are
 * the same. Whoever saves is told, to tell the writer and the person.
 */
export interface BroughtBack {
  /** What it was read as: a block's or an element's id, a card's name, or a table's id, `#` and a row or column. */
  was: string
  /** The block or element that holds the words now. */
  now: string
}

/** A file or picture that the save took out. */
export interface Removed {
  id: string
  address: string
  /** Its name, or its caption. */
  title: string
}

export interface MergeContext {
  tree: Tree
  read: NoteRead
  sources: Sources
  since: Since
  broughtBack: BroughtBack[]
  removed: Removed[]
  files: FileAddresses
  /** Whether what was sent has this address anywhere. */
  mentioned: (address: string) => boolean
  /** Removals left to the end, to be judged on the note as the save leaves it. */
  leaving: (() => void)[]
}

/** Makes the removals that were left until everything written was in the note. */
export function settle({ leaving }: MergeContext): void {
  while (leaving.length) leaving.shift()!()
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
  // Code holds no blocks, so what was under it follows it: the new block goes in before what is lifted out.
  if (after.kind !== "code") {
    for (const child of childIds(block).toArray()) {
      tree.detach(child)
      tree.push(child, is)
    }
  }
  tree.beside(is, was, after.kind === "code" ? "before" : "after")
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

/**
 * Opens an app block where the writer's line says. Of the app that was read, only what the writer changed is written.
 * Another app, by the writer or by somebody since, takes all of the writer's line, so that no app stands open at a page
 * nobody wrote.
 */
export function setPlace(block: YBlock, before: AppPlace, after: AppPlace): void {
  const another = before.app !== after.app || block.get("prop:app") !== before.app
  for (const key of ["app", "path", "part"] as const) {
    if (another || before[key] !== after[key]) block.set(`prop:${key}`, after[key])
  }
}

/** A caption or a file's name, which somebody else may have changed too. */
const TITLES: Partial<Record<Block["kind"], [string, "caption" | "name"]>> = {
  image: ["prop:caption", "caption"],
  file: ["prop:name", "name"],
}

function retitle(block: YBlock, before: Block, after: Block): void {
  const title = TITLES[before.kind]
  if (!title || !("address" in before) || !("address" in after)) return
  const [key, field] = title
  const [was, is] = [before, after].map((side) => String((side as unknown as Record<string, unknown>)[field]))
  if (was !== is) block.set(key, mergeString(was, String(block.get(key) ?? ""), is))
}

/** Properties the writer changed, and only those: one that somebody else changed meanwhile stays. */
function setProps(block: YBlock, before: Block, after: Block): void {
  const set: Put = (key, was, is) => {
    if (was !== is) block.set(key, is)
  }
  const props = PROPS[before.kind] as ((set: Put, before: Block, after: Block) => void) | undefined
  props?.(set, before, after)
  if (before.kind === "app" && after.kind === "app") setPlace(block, before, after)
  retitle(block, before, after)
}

function words(into: Target, read: ReadText, before: Block, after: Block, find: (words: string) => Y.Text | null): void {
  const [was, is] = [deltaFor(before), deltaFor(after)]
  if (was && is && !sameDelta(was, is)) mergeText({ before: was, after: is, read, into, find })
}

function table(context: MergeContext, id: string, block: YBlock, before: Block, after: Block): void {
  const shape = context.read.tables[id]
  if (before.kind !== "table" || after.kind !== "table" || !shape) return
  const back = mergeTable({ block, before: before.rows, after: after.rows, shape, read: context.read, id })
  context.broughtBack.push(...back.map((line) => ({ was: `${id}#${line}`, now: id })))
}

/** The block's id now; "gone" when there is nothing to do; "make" when the writer's words need a block again. */
export type Changed = { id: string } | "gone" | "make"

function changeGone(context: MergeContext, id: string, before: Block, after: Block, differs: boolean): Changed {
  if (!differs) return "gone"
  const [was, is] = [deltaFor(before), deltaFor(after)]
  if (!was || !is) return "make"
  const read = context.read.texts[id]
  const copy = read ? findCopy(context.since, read.text, { gone: id, flavour: FLAVOURS[before.kind] }) : null
  // Somebody has turned it into another kind. The words change where they are now, and code has them as written.
  if (copy) {
    const isCode = flavourOf(copy.parent as YBlock) === FLAVOURS.code
    const said = (delta: Delta): Delta => (isCode ? [{ insert: writeInline(delta) }] : delta)
    if (!sameDelta(was, is)) mergeText({ before: said(was), after: said(is), read: read!, into: target(copy, []), find: () => copy })
  }
  // Words that were only emptied or left as they were do not bring a block back.
  else if (!sameDelta(was, is) && plain(is)) return "make"
  return "gone"
}

/** Changes a block that is there, turning it into another kind first where that is what was written. */
function changeFound(context: MergeContext, found: YBlock, before: Block, after: Block): YBlock {
  const id = before.id!
  const turned = before.kind === after.kind ? null : turn(context, found, after)
  const block = turned?.block ?? found
  if (!turned) setProps(block, before, after)
  const text = textOf(block)
  const read = context.read.texts[id]
  if (text && read) {
    const tail = (gone: string) => findCopy(context.since, gone, { split: idOf(block) })
    words(target(text, turned?.keys), read, before, after, tail)
  }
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
