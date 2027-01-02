/** What is read off a note's document as it is stored: its title and words for search, and the files it names. */
import * as Y from "yjs"
import { fileSources } from "./file-sources.js"
import { isNoteChip } from "./markdown/addresses.js"
import { cardNotes } from "./markdown/note.js"
import { appBlocks, elementsOf } from "./markdown/surface.js"

export interface SearchText {
  title?: string
  body: string
  /** The sources the document names, recorded with the words (files.ts). */
  files: string[]
  /** Whether the canvas has anything of its own. */
  canvas: boolean
}

/** Words a block holds as plain values. */
const PLAIN_WORDS = ["prop:caption", "prop:name"]

/** What stands for a link that shows its note's title, which is not among a note's words: a list and a search show this. */
export const LINK_SHOWN = "↗"

/** A text's words. A link to a note is one space in it, which nobody would see in a line of a list. */
function textWords(text: Y.Text): string {
  const plain = text.toString()
  if (!plain.includes(" ")) return plain
  return (text.toDelta() as Array<{ insert: unknown; attributes?: { link?: string } }>).map(({ insert, attributes }) => {
    if (typeof insert !== "string") return ""
    const link = attributes?.link
    return link && isNoteChip(insert, link) ? LINK_SHOWN.repeat(insert.length) : insert
  }).join("")
}

/** Every text under a value, in order. With no recursion: an editor decides how deep a value goes. */
function collect(value: unknown, into: string[]): void {
  const left = [value]
  while (left.length) {
    const next = left.pop()
    if (next instanceof Y.Text) into.push(textWords(next))
    else if (next instanceof Y.Map) for (const inner of [...next.values()].reverse()) left.push(inner)
    else if (next instanceof Y.Array) for (const inner of next.toArray().reverse()) left.push(inner)
  }
}

function wordsOf(block: Y.Map<unknown>, into: string[]): void {
  for (const [key, value] of block) {
    if (key === "sys:children" || key === "prop:title" && block.get("sys:flavour") === "affine:page") continue
    if (PLAIN_WORDS.includes(key) && typeof value === "string") into.push(value)
    else collect(value, into)
  }
}

/** The title and the words of a note, canvas included, in reading order as far as the tree has one. */
export function searchText(doc: Y.Doc): SearchText {
  const blocks = doc.getMap<Y.Map<unknown>>("blocks")
  const page = [...blocks.keys()].sort().find((id) => blocks.get(id)!.get("sys:flavour") === "affine:page")
  const seen = new Set<string>()
  const words: string[] = []
  const walk = (from: string): void => {
    const left = [from]
    while (left.length) {
      const id = left.pop()!
      const block = blocks.get(id)
      if (!block || seen.has(id)) continue
      seen.add(id)
      wordsOf(block, words)
      const children = block.get("sys:children")
      if (children instanceof Y.Array) for (const child of children.toArray().reverse()) left.push(child as string)
    }
  }
  if (page !== undefined) walk(page)
  for (const id of blocks.keys()) walk(id)
  const title = page === undefined ? undefined : blocks.get(page)!.get("prop:title")
  return {
    title: title instanceof Y.Text ? title.toString() : undefined,
    body: words.filter(Boolean).join("\n"),
    files: fileSources(doc),
    canvas: cardNotes(doc).length > 0 || appBlocks(doc).length > 0 || (elementsOf(doc)?.size ?? 0) > 0,
  }
}
