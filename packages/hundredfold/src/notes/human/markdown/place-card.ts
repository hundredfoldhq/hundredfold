/** Where a new card goes on the canvas: beside what it is joined to, or else in the first free space. */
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

/** Everything drawn on the canvas that takes up room, by id. */
export function boxes(doc: Y.Doc): Map<string, Box> {
  const out = new Map<string, Box>()
  const add = (id: unknown, value: unknown): void => {
    const box = boxOf(value)
    if (box && box.w > 0 && box.h > 0) out.set(String(id), box)
  }
  const root = rootOf(doc)
  const surface = surfaceOf(doc)
  const blocks: YBlock[] = [...(root ? childrenOf(doc, root) : []), ...(surface ? childrenOf(doc, surface) : [])]
  for (const block of blocks) if (flavourOf(block) !== "affine:surface") add(block.get("sys:id"), block.get("prop:xywh"))
  for (const [id, element] of elementsOf(doc) ?? []) add(id, element.get("xywh"))
  return out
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
