/**
 * The note as the Markdown an agent reads, with a revision that stands for exactly that text, and what is needed to
 * later tell which characters of the note the agent's words came from.
 */
import { createHash } from "node:crypto"
import type * as Y from "yjs"
import { appLine } from "../../../shared/gateway-events.js"
import { nameOf, PAGE, writeCanvas, type CanvasBlock } from "./canvas.js"
import { readingOrder } from "./place-card.js"
import { assertSound } from "./sound.js"
import {
  addressOf,
  eitherForm,
  blocksOf,
  cardNotes,
  cellKey,
  childIds,
  type FileAddresses,
  flavourOf,
  idOf,
  pageNotes,
  readBlocks,
  readPage,
  tableShape,
  type TableShape,
  textOf,
  type YBlock,
} from "./note.js"
import { arrows, canvasApps, canvasWords, type Words } from "./surface.js"
import { type Block, flatten } from "./types.js"
import { write, type Written } from "./write.js"
import { entries, type IdRun, idRuns } from "./ytext.js"

/** A text as it was read: its words and its characters' ids. */
export interface ReadText {
  text: string
  runs: IdRun[]
}

export interface ReadArrow {
  id: string
  from: string
  to: string
  label: string
}

/** Stored beside the revision. Plain JSON. */
export interface NoteRead {
  revision: string
  markdown: string
  /** The page's block starting on each line, by line number. */
  page: Written["owners"]
  /** The same for each card, by its name, in the card's own text. */
  cards: Record<string, Written["owners"]>
  /** By block id, `id#cell` for a table's cell, and element id for canvas text and arrows' labels. */
  texts: Record<string, ReadText>
  tables: Record<string, TableShape>
  /** Every block the note held. One that is not here was added by somebody since. */
  blocks: string[]
  /** The note's pictures and files, by the address each is read at. */
  files: Record<string, { source: string; attachment: boolean; name: string }>
  /** Each picture's caption and file's name, by block, as stored: Markdown does not give every character back. */
  titles: Record<string, string>
  /** The id of the entry that listed each block under its parent, which says where it was after it has gone. */
  listed: Record<string, [client: number, clock: number]>
  arrows: ReadArrow[]
}

export const revisionOf = (markdown: string): string => createHash("sha256").update(markdown).digest("hex")

export const readText = (text: Y.Text): ReadText => ({ text: text.toString(), runs: idRuns(text) })

export const wordsOf = (words: Words): string =>
  "text" in words ? words.text.toString() : String(words.block.get(words.prop))

function tableTexts(stored: YBlock, id: string, into: NoteRead): void {
  const shape = tableShape(stored)
  into.tables[id] = shape
  const cells = shape.rows.flatMap((row) => shape.columns.map((column) => [row, column] as const))
  for (const [row, column] of cells) {
    const text = textOf(stored, cellKey(row, column))
    if (text) into.texts[`${id}#${row}:${column}`] = readText(text)
  }
}

function blockTexts(doc: Y.Doc, block: Block, into: NoteRead): void {
  const stored = blocksOf(doc).get(block.id!)!
  if (block.kind === "table") return tableTexts(stored, block.id!, into)
  const text = textOf(stored)
  if (text) into.texts[block.id!] = readText(text)
}

export function noteFiles(doc: Y.Doc, options: FileAddresses): NoteRead["files"] {
  const found: NoteRead["files"] = {}
  for (const block of blocksOf(doc).values()) {
    const flavour = flavourOf(block)
    if (flavour !== "affine:image" && flavour !== "affine:attachment") continue
    const source = String(block.get("prop:sourceId") ?? "")
    const name = String(block.get("prop:name") ?? "")
    found[addressOf(block, options)] = { source, attachment: flavour === "affine:attachment", name }
  }
  return found
}

/** A picture's caption or a file's name, or null for any other block. */
export function titleOf(block: YBlock): string | null {
  const flavour = flavourOf(block)
  if (flavour === "affine:image") return String(block.get("prop:caption") ?? "")
  return flavour === "affine:attachment" ? String(block.get("prop:name") ?? "") : null
}

/** The id of the entry that lists each block under its parent now. */
export function listings(doc: Y.Doc): NoteRead["listed"] {
  const found: NoteRead["listed"] = {}
  for (const block of blocksOf(doc).values()) {
    const children = childIds(block)
    for (const entry of children ? entries(children) : []) if ("value" in entry) found[entry.value] = entry.id
  }
  return found
}

/** How a reader that wants other addresses than the note's changes what is written. */
export interface Rewrite {
  /** A container's blocks as they are to be written. */
  blocks: (blocks: Block[]) => Block[]
  /** Whether a link to this is to stay a link. */
  isLinked: (address: string) => boolean
}

/** One container's blocks as Markdown, with their texts noted. */
function part(doc: Y.Doc, blocks: Block[], into: NoteRead, rewrite?: Rewrite): Written {
  for (const { block } of flatten(blocks)) blockTexts(doc, block, into)
  const own = (address: string): boolean => eitherForm((one) => Object.hasOwn(into.files, one), address)
  return write(rewrite ? rewrite.blocks(blocks) : blocks, { isNoteFile: (address) => own(address) || !!rewrite?.isLinked(address) })
}

/** Whether the note has anything the canvas block lists. */
export const hasCanvas = (doc: Y.Doc): boolean =>
  cardNotes(doc).length + canvasWords(doc).length + canvasApps(doc).length + arrows(doc).length > 0

/** The reading order of what the canvas block has a line for. */
const canvasOrder = (doc: Y.Doc): Map<string, number> => {
  const named = [...canvasWords(doc).map((words) => words.name), ...canvasApps(doc).map((app) => app.id)]
  return readingOrder(doc, [...cardNotes(doc).map(idOf), ...named])
}

/**
 * Arrows with the names the canvas block uses: the page's cards all go by one. In the order of what they come from, the
 * page first, and then of what they go to.
 */
export function namedArrows(doc: Y.Doc, order = canvasOrder(doc)): (ReadArrow & { label: string })[] {
  const page = new Set(pageNotes(doc).map(idOf))
  const name = (id: string): string => (page.has(id) ? PAGE : nameOf(id))
  const at = (id: string): number => (page.has(id) ? -1 : (order.get(id) ?? order.size))
  return arrows(doc)
    .map(({ id, from, to, element }) => ({
      id,
      from: name(from),
      to: name(to),
      label: (element.get("text") as Y.Text | undefined)?.toString() ?? "",
      places: [at(from), at(to)] as const,
    }))
    .sort((a, b) => a.places[0] - b.places[0] || a.places[1] - b.places[1]
      || `${a.from} ${a.to} ${a.label}`.localeCompare(`${b.from} ${b.to} ${b.label}`))
    .map(({ places: _places, ...arrow }) => arrow)
}

function canvasPart(doc: Y.Doc, files: FileAddresses, into: NoteRead, rewrite?: Rewrite): CanvasBlock {
  const order = canvasOrder(doc)
  /** What says nowhere it is comes last, as it was found. */
  const at = (id: string): number => order.get(id) ?? order.size
  const cards = cardNotes(doc).map((card) => {
    const name = nameOf(idOf(card))
    const written = part(doc, readBlocks(doc, card, files), into, rewrite)
    into.cards[name] = written.owners
    return { name, text: written.markdown, line: at(idOf(card)) }
  })
  const texts = canvasWords(doc).map((words) => {
    const name = nameOf(words.name)
    if ("text" in words) into.texts[name] = readText(words.text)
    return { name, text: wordsOf(words), line: at(words.name) }
  })
  const apps = canvasApps(doc).map(({ id, place }) => ({ name: nameOf(id), text: appLine(place), line: at(id) }))
  into.arrows = namedArrows(doc, order)
  for (const { id, element } of arrows(doc)) {
    const label = element.get("text") as Y.Text | undefined
    if (label) into.texts[id] = readText(label)
  }
  return { cards, texts, apps, arrows: into.arrows.map((arrow) => ({ ...arrow, line: 0 })) }
}

export function readNote(doc: Y.Doc, files: FileAddresses, rewrite?: Rewrite): NoteRead {
  assertSound(doc)
  const read: NoteRead = { revision: "", markdown: "", page: {}, cards: {}, texts: {}, tables: {}, blocks: [], files: {}, titles: {}, listed: {}, arrows: [] }
  read.blocks = [...blocksOf(doc).keys()]
  read.listed = listings(doc)
  read.files = noteFiles(doc, files)
  read.titles = Object.fromEntries(
    [...blocksOf(doc)].flatMap(([id, block]) => {
      const title = titleOf(block)
      return title === null ? [] : [[id, title]]
    }),
  )
  const page = part(doc, readPage(doc, files), read, rewrite)
  read.page = page.owners
  const canvas = canvasPart(doc, files, read, rewrite)
  const drawn = canvas.cards.length + canvas.texts.length + canvas.apps.length + canvas.arrows.length > 0
  // Page code that would be taken for the canvas block is followed by the block itself, empty.
  const looksLikeCanvas = /(^|\n)(`{3,}|~{3,})canvas[ \t]*\n([^\n]*\n)*\2$/.test(page.markdown)
  const block = drawn || looksLikeCanvas ? writeCanvas(canvas) : ""
  read.markdown = [page.markdown, block].filter(Boolean).join("\n\n")
  read.revision = revisionOf(read.markdown)
  return read
}
