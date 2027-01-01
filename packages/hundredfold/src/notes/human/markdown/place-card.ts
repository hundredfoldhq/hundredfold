/** Where things are on the canvas: the order a reader comes to them in, and where a new card goes. */
import { childrenOf, surfaceOf, rootOf, type YBlock, flavourOf } from "./note.js"
import type * as Y from "yjs"
import { elementsOf } from "./surface.js"

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** The editor's own width for a card. */
export const CARD_WIDTH = 498
/** Room for an arrow and its label between two cards. */
const GAP = 180

const boxOf = (value: unknown): Box | null => {
  if (typeof value !== "string") return null
  try {
    const [x, y, w, h] = JSON.parse(value) as number[]
    return [x, y, w, h].every(Number.isFinite) ? { x, y, w, h } : null
  } catch {
    return null
  }
}

export const xywh = ({ x, y, w, h }: Box): string => `[${x},${y},${w},${h}]`

/** Everything drawn on the canvas that says where it is, by id. */
function drawn(doc: Y.Doc): [string, Box][] {
  const root = rootOf(doc)
  const surface = surfaceOf(doc)
  const blocks: YBlock[] = [...(root ? childrenOf(doc, root) : []), ...(surface ? childrenOf(doc, surface) : [])]
  const said: [unknown, unknown][] = [
    ...blocks.filter((block) => flavourOf(block) !== "affine:surface")
      .map((block): [unknown, unknown] => [block.get("sys:id"), block.get("prop:xywh")]),
    ...[...(elementsOf(doc) ?? [])].map(([id, element]): [unknown, unknown] => [id, element.get("xywh")]),
  ]
  return said.flatMap(([id, value]) => {
    const box = boxOf(value)
    return box ? [[String(id), box]] : []
  })
}

/** Everything drawn on the canvas that takes up room, by id. */
export const boxes = (doc: Y.Doc): Map<string, Box> => new Map(drawn(doc).filter(([, { w, h }]) => w > 0 && h > 0))

/** Tops this close are one row: a reader takes the two as side by side. */
const ROW = 60

/** Where each thing on the canvas comes for a reader (FR-025): row by row from the top, and along a row from the left. */
export function readingOrder(doc: Y.Doc): Map<string, number> {
  const placed = drawn(doc).map(([id, box]) => ({ id, ...box }))
  type Placed = (typeof placed)[number]
  const across = (a: Placed, b: Placed): number => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1)
  const rows: Placed[][] = []
  for (const one of placed.sort((a, b) => a.y - b.y || across(a, b))) {
    const row = rows.at(-1)
    if (row && one.y - row[0]!.y < ROW) row.push(one)
    else rows.push([one])
  }
  return new Map(rows.flatMap((row) => row.sort(across)).map(({ id }, at) => [id, at]))
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** A card's height is its words'; this is near enough to keep two from landing on each other. */
export const heightFor = (text: string): number =>
  60 + 30 * text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 45)), 0)

export function freeBox(doc: Y.Doc, beside: string | undefined, height: number): Box {
  const taken = boxes(doc)
  const near = (beside === undefined ? undefined : taken.get(beside)) ?? taken.values().next().value
  const box: Box = { x: near ? near.x + near.w + GAP : 0, y: near?.y ?? 0, w: CARD_WIDTH, h: height }
  for (let hit = [...taken.values()].find((other) => overlaps(box, other)); hit; ) {
    box.y = hit.y + hit.h + GAP / 2
    hit = [...taken.values()].find((other) => overlaps(box, other))
  }
  return box
}
