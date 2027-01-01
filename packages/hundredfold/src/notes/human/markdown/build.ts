/** Puts new blocks into a stored note, shaped as the editor makes them. */
import { randomBytes, randomInt } from "node:crypto"
import * as Y from "yjs"
import { APP_BLOCK, type AppPlace } from "../../../shared/gateway-events.js"
import { blocksOf, cellKey, childIds, idOf, pageNotes, rootOf, surfaceOf, type YBlock } from "./note.js"
import type { Block, BlockKind, Delta } from "./types.js"
import { keyBetween } from "./order-keys.js"

/** Letters, digits, `-` and `_`, and unguessable: the editor writes ids into its page. */
export const newId = (): string => randomBytes(9).toString("base64url")

export function textFrom(delta: Delta): Y.Text {
  const text = new Y.Text()
  if (delta.length) text.applyDelta(delta)
  return text
}

export const FLAVOURS: Record<BlockKind, string> = {
  paragraph: "affine:paragraph",
  list: "affine:list",
  code: "affine:code",
  divider: "affine:divider",
  table: "affine:table",
  image: "affine:image",
  file: "affine:attachment",
  app: APP_BLOCK,
}

/** A new app's height on the page, in pixels. */
export const APP_HEIGHT = 360

const PLACE = { "prop:index": "a0", "prop:xywh": "[0,0,0,0]", "prop:lockedBySelf": false, "prop:rotate": 0 }

/** What a new app's block holds. On the page it is as wide as the note; on the canvas `xywh` says its size. */
export const appProps = ({ app, path, part }: AppPlace, xywh = PLACE["prop:xywh"]): Record<string, unknown> => ({
  "prop:app": app,
  "prop:path": path,
  "prop:part": part,
  "prop:width": 0,
  "prop:height": APP_HEIGHT,
  "prop:index": "a0",
  "prop:xywh": xywh,
  "prop:lockedBySelf": false,
})

export interface Sources {
  /** The source a picture or file address stands for. */
  sourceOf: (address: string) => string
}

/** Puts a block in the map with no children, under no parent yet. */
export function addBlock(doc: Y.Doc, flavour: string, props: Record<string, unknown>, version = 1): YBlock {
  const block: YBlock = new Y.Map()
  const id = newId()
  block.set("sys:id", id)
  block.set("sys:flavour", flavour)
  block.set("sys:version", version)
  block.set("sys:children", new Y.Array<string>())
  for (const [key, value] of Object.entries(props)) block.set(key, value)
  blocksOf(doc).set(id, block)
  return block
}

export function tableProps(rows: Delta[][]): Record<string, unknown> {
  const props: Record<string, unknown> = {}
  const keys = (count: number): string[] => {
    let last: string | null = null
    return Array.from({ length: count }, () => (last = keyBetween(last, null)))
  }
  const ids = (part: "rows" | "columns", id: "rowId" | "columnId", count: number): string[] =>
    keys(count).map((order) => {
      const own = newId()
      props[`prop:${part}.${own}.${id}`] = own
      props[`prop:${part}.${own}.order`] = order
      return own
    })
  const columns = ids("columns", "columnId", rows[0]?.length ?? 0)
  ids("rows", "rowId", rows.length).forEach((row, r) => {
    columns.forEach((column, c) => {
      props[cellKey(row, column)] = textFrom(rows[r][c] ?? [])
    })
  })
  return props
}

function propsOf(block: Block, sources: Sources): Record<string, unknown> {
  switch (block.kind) {
    case "paragraph":
      return { "prop:type": block.type, "prop:text": textFrom(block.text), "prop:collapsed": false }
    case "list":
      return {
        "prop:type": block.type,
        "prop:text": textFrom(block.text),
        "prop:checked": block.checked,
        "prop:collapsed": false,
        "prop:order": block.order,
      }
    case "code":
      return {
        "prop:text": new Y.Text(block.code),
        "prop:language": block.language,
        "prop:wrap": false,
        "prop:caption": "",
      }
    case "divider":
      return {}
    case "table":
      return tableProps(block.rows)
    case "app":
      return appProps(block)
    case "image":
      return {
        ...PLACE,
        "prop:caption": block.caption,
        "prop:sourceId": sources.sourceOf(block.address),
        "prop:width": 0,
        "prop:height": 0,
        "prop:size": -1,
      }
    case "file":
      return {
        ...PLACE,
        "prop:name": block.name,
        "prop:size": 0,
        "prop:type": "application/octet-stream",
        "prop:sourceId": sources.sourceOf(block.address),
        "prop:embed": false,
        "prop:style": "horizontalThin",
        "prop:footnoteIdentifier": null,
      }
  }
}

/** The block itself, without its children. */
export const makeBlock = (doc: Y.Doc, block: Block, sources: Sources): YBlock =>
  addBlock(doc, FLAVOURS[block.kind], propsOf(block, sources))

export const object = (value: Record<string, unknown>): Y.Map<unknown> =>
  new Y.Map(Object.entries(value))

export function append(parent: YBlock, child: YBlock): void {
  childIds(parent).push([idOf(child)])
}

export function ensureRoot(doc: Y.Doc, title = ""): YBlock {
  const found = rootOf(doc)
  if (found) return found
  return addBlock(doc, "affine:page", { "prop:title": new Y.Text(title) }, 2)
}

export function ensureSurface(doc: Y.Doc): YBlock {
  const found = surfaceOf(doc)
  if (found) return found
  const elements = object({ type: "$blocksuite:internal:native$", value: new Y.Map() })
  const surface = addBlock(doc, "affine:surface", { "prop:elements": elements }, 5)
  childIds(ensureRoot(doc)).insert(0, [idOf(surface)])
  return surface
}

const NOTE_STYLE = { borderRadius: 8, borderSize: 4, borderStyle: "none", shadowType: "--affine-note-shadow-box" }

/** A card. `both` shows on the page and the canvas; `edgeless`, on the canvas alone. */
export function addNote(doc: Y.Doc, displayMode: "both" | "edgeless", xywh: string): YBlock {
  const note = addBlock(doc, "affine:note", {
    "prop:xywh": xywh,
    "prop:background": object({ dark: "#18181b", light: "#ffffff" }),
    "prop:index": "a0",
    "prop:lockedBySelf": false,
    "prop:hidden": false,
    "prop:displayMode": displayMode,
    "prop:edgeless": object({ style: object(NOTE_STYLE) }),
  })
  append(ensureRoot(doc), note)
  return note
}

export function ensurePageNote(doc: Y.Doc): YBlock {
  const found = pageNotes(doc).at(-1)
  if (found) return found
  ensureSurface(doc)
  return addNote(doc, "both", "[0,0,800,95]")
}

export const randomSeed = (): number => randomInt(0x7fffffff)
