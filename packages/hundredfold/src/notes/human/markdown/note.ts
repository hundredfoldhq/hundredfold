/**
 * The stored note, as the editor keeps it: a map of blocks, each with its flavour, its children's ids and its
 * properties. The page is what the cards that show on the page hold; a card that shows only on the canvas is one
 * of the canvas block's lines.
 */
import * as Y from "yjs"
import { APP_BLOCK, appPlace } from "../../../shared/gateway-events.js"
import { isRemotePicture } from "./addresses.js"
import type { Block, Delta, ListType, Marks, ParagraphType } from "./types.js"
import { MARK_KEYS, tidy } from "./types.js"

export type YBlock = Y.Map<unknown>

export const blocksOf = (doc: Y.Doc): Y.Map<YBlock> => doc.getMap<YBlock>("blocks")
export const flavourOf = (block: YBlock): string => block.get("sys:flavour") as string
export const childIds = (block: YBlock): Y.Array<string> => block.get("sys:children") as Y.Array<string>
export const textOf = (block: YBlock, key = "prop:text"): Y.Text | null => {
  const text = block.get(key)
  return text instanceof Y.Text ? text : null
}

export function childrenOf(doc: Y.Doc, block: YBlock): YBlock[] {
  const blocks = blocksOf(doc)
  return childIds(block).toArray().flatMap((id) => blocks.get(id) ?? [])
}

export const idOf = (block: YBlock): string => block.get("sys:id") as string

export function rootOf(doc: Y.Doc): YBlock | null {
  for (const block of blocksOf(doc).values()) if (flavourOf(block) === "affine:page") return block
  return null
}

const byFlavour = (doc: Y.Doc, block: YBlock | null, flavour: string): YBlock[] =>
  block ? childrenOf(doc, block).filter((child) => flavourOf(child) === flavour) : []

export const surfaceOf = (doc: Y.Doc): YBlock | null => byFlavour(doc, rootOf(doc), "affine:surface")[0] ?? null

const onCanvasOnly = (note: YBlock): boolean => note.get("prop:displayMode") === "edgeless"

/** The cards whose words are the page. */
export const pageNotes = (doc: Y.Doc): YBlock[] => byFlavour(doc, rootOf(doc), "affine:note").filter((note) => !onCanvasOnly(note))

export const cardNotes = (doc: Y.Doc): YBlock[] => byFlavour(doc, rootOf(doc), "affine:note").filter(onCanvasOnly)

/** The formatting Markdown has, out of whatever a run carries. */
function marksOf(attributes: Record<string, unknown> | undefined): Marks | undefined {
  const marks: Record<string, unknown> = {}
  for (const key of MARK_KEYS) {
    const value = attributes?.[key]
    if (value) marks[key] = key === "link" ? String(value) : true
  }
  return Object.keys(marks).length ? (marks as Marks) : undefined
}

export function deltaOf(text: Y.Text | null): Delta {
  const runs = (text?.toDelta() ?? []) as { insert: unknown; attributes?: Record<string, unknown> }[]
  return tidy(
    runs.flatMap(({ insert, attributes }) => {
      if (typeof insert !== "string") return []
      const marks = marksOf(attributes)
      return [marks ? { insert, attributes: marks } : { insert }]
    }),
  )
}

export interface TableShape {
  rows: string[]
  columns: string[]
}

/** Whether row or column `a`, with order key `x`, stands before `b`, with `y`. */
export const standsBefore = (x: string, a: string, y: string, b: string): boolean => (x === y ? a < b : x < y)

export const cellKey = (row: string, column: string): string => `prop:cells.${row}:${column}.text`

/** A table is stored flat: one key for each property of each row, column and cell. */
export function tableShape(block: YBlock): TableShape {
  const sorted = (part: "rows" | "columns"): string[] => {
    const pattern = new RegExp(`^prop:${part}\\.(.+)\\.order$`)
    const found = [...block.keys()].flatMap((key) => {
      const match = pattern.exec(key)
      return match ? [[match[1], String(block.get(key))] as const] : []
    })
    return found.sort(([a, x], [b, y]) => (standsBefore(x, a, y, b) ? -1 : 1)).map(([id]) => id)
  }
  return { rows: sorted("rows"), columns: sorted("columns") }
}

export interface FileAddresses {
  /** The address a picture or file of this note is read at. */
  fileAddress: (sourceId: string) => string
}

/** Ends an attached file's address, so that one source used as both says which a line is. A server never sees it. */
const ATTACHED = "#file"

/** Whether it is one of these, with the mark or without: a link to an attached file may have either. */
export const eitherForm = (has: (address: string) => boolean, address: string): boolean => has(address) || has(address + ATTACHED)

export const sourceOf = (block: YBlock): string => String(block.get("prop:sourceId") ?? "")

/** A picture's or file's source as an address: itself when it already is one, else where the note serves it. */
export function addressOf(block: YBlock, { fileAddress }: FileAddresses): string {
  const source = sourceOf(block)
  if (!source) return ""
  const address = isRemotePicture(source) ? source : fileAddress(source)
  return flavourOf(block) === "affine:attachment" ? address + ATTACHED : address
}

type Reader = (block: YBlock, base: { id: string; children: Block[] }, files: FileAddresses) => Block | null

const text = (block: YBlock): Delta => deltaOf(textOf(block))

const readers: Record<string, Reader> = {
  "affine:paragraph": (block, base) => ({
    ...base,
    kind: "paragraph",
    type: (block.get("prop:type") as ParagraphType) ?? "text",
    text: text(block),
  }),
  "affine:list": (block, base) => ({
    ...base,
    kind: "list",
    type: (block.get("prop:type") as ListType) ?? "bulleted",
    text: text(block),
    checked: block.get("prop:checked") === true,
    order: typeof block.get("prop:order") === "number" ? (block.get("prop:order") as number) : null,
  }),
  "affine:code": (block, base) => ({
    ...base,
    kind: "code",
    code: textOf(block)?.toString() ?? "",
    language: (block.get("prop:language") as string | null) ?? null,
  }),
  "affine:divider": (_block, base) => ({ ...base, kind: "divider" }),
  // One whose app, path or part is not plain is in no text, and so is never taken out by a save.
  [APP_BLOCK]: (block, base) => {
    const place = appPlace(block.get("prop:app"), block.get("prop:path"), block.get("prop:part"))
    return place && { ...base, kind: "app", ...place }
  },
  "affine:table": (block, base) => {
    const { rows, columns } = tableShape(block)
    const cells = rows.map((row) => columns.map((column) => deltaOf(textOf(block, cellKey(row, column)))))
    return { ...base, kind: "table", rows: cells }
  },
  "affine:image": (block, base, files) => ({
    ...base,
    kind: "image",
    address: addressOf(block, files),
    caption: String(block.get("prop:caption") ?? ""),
  }),
  "affine:attachment": (block, base, files) => ({
    ...base,
    kind: "file",
    address: addressOf(block, files),
    name: String(block.get("prop:name") ?? ""),
  }),
}

/** A block of a kind a note does not have keeps what words it holds, and is otherwise left alone. */
const unknown: Reader = (block, base) => (textOf(block) ? { ...base, kind: "paragraph", type: "text", text: text(block) } : null)

/** Whether anything under `holder` is a block the text does not show as it is: its words at the most, or nothing. */
export const hasBlocksNotShown = (doc: Y.Doc, holder: YBlock, files: FileAddresses): boolean =>
  childrenOf(doc, holder).some((block) => {
    const flavour = flavourOf(block)
    const shown = Object.hasOwn(readers, flavour) && readers[flavour]!(block, { id: idOf(block), children: [] }, files)
    return !shown || hasBlocksNotShown(doc, block, files)
  })

export function readBlocks(doc: Y.Doc, holder: YBlock, files: FileAddresses): Block[] {
  return childrenOf(doc, holder).flatMap((block) => {
    const base = { id: idOf(block), children: readBlocks(doc, block, files) }
    const read = (readers[flavourOf(block)] ?? unknown)(block, base, files)
    return read ? [read] : base.children
  })
}

export const readPage = (doc: Y.Doc, files: FileAddresses): Block[] =>
  pageNotes(doc).flatMap((note) => readBlocks(doc, note, files))
