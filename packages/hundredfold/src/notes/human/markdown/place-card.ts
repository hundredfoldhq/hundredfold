/** Where things are on the canvas: the order a reader comes to them in, and where a new card goes. */
import { childrenOf, surfaceOf, rootOf, type YBlock, flavourOf } from "./note.js"
import * as Y from "yjs"
import { APP_HEIGHT } from "./build.js"
import { elementsOf, type YElement } from "./surface.js"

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

const plainOf = (value: unknown): unknown => (value instanceof Y.AbstractType ? value.toJSON() : value)

const join = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/** The smallest box holding all of these. */
const around = (found: (Box | null)[]): Box | null =>
  found.reduce<Box | null>((all, box) => (all && box ? join(all, box) : (all ?? box)), null)

/** Where the label the editor drew on an arrow is. */
function labelOf(arrow: YElement): Box | null {
  const value = plainOf(arrow.get("labelXYWH"))
  if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isFinite)) return null
  const [x, y, w, h] = value as number[]
  return { x, y, w, h }
}

const middleOf = (box: Box | null): Box | null => box && { x: box.x + box.w / 2, y: box.y + box.h / 2, w: 0, h: 0 }

/** Where one end of an arrow is: on what it is joined to, or where it was left. */
function endOf(value: unknown, at: (id: string) => Box | null): Box | null {
  const end = Object(plainOf(value)) as { id?: unknown; position?: unknown }
  if (typeof end.id === "string") return middleOf(at(end.id))
  const [x, y] = Array.isArray(end.position) ? (end.position as number[]) : []
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y, w: 0, h: 0 } : null
}

/** Arrows on arrows and groups in groups are not followed further than this. */
const DEPTH = 16

/**
 * Says where a thing is. The editor works out the box of an arrow and of a group as it draws, and keeps neither: an
 * arrow is read where its label is, or else midway between its ends, and a group where what is in it is. Each is worked
 * out once, however many others lead to it.
 */
function placer(stored: Map<string, Box>, elements: Y.Map<YElement> | null): (id: string) => Box | null {
  const known = new Map<string, Box | null>()
  const placeOf = (id: string, depth: number): Box | null => {
    const element = elements?.get(id)
    const type = element?.get("type")
    if (type !== "connector" && type !== "group") return stored.get(id) ?? null
    const found = known.get(id)
    if (found !== undefined) return found
    if (depth === DEPTH) return null
    // Marked before it is worked out, so that one which leads back to itself ends there.
    known.set(id, null)
    const at = (other: string): Box | null => placeOf(other, depth + 1)
    const box = type === "group"
      ? around(Object.keys(Object(plainOf(element!.get("children")))).map(at))
      : labelOf(element!) ?? middleOf(around([endOf(element!.get("source"), at), endOf(element!.get("target"), at)]))
    known.set(id, box)
    return box
  }
  return (id) => placeOf(id, 0)
}

/** Tops this close, of two that overlap in height, are one row: a reader takes them as side by side. */
const ROW = 60

/**
 * Where each of these comes for a reader (FR-025): row by row from the top, and along a row from the left. Only what is
 * read makes rows, so a stroke or an empty shape moves nothing.
 */
export function readingOrder(doc: Y.Doc, ids: string[]): Map<string, number> {
  const placeOf = placer(new Map(drawn(doc)), elementsOf(doc))
  const placed = ids.flatMap((id) => {
    const box = placeOf(id)
    return box ? [{ id, ...box }] : []
  })
  type Placed = (typeof placed)[number]
  const across = (a: Placed, b: Placed): number => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1)
  const rows: Placed[][] = []
  for (const one of placed.sort((a, b) => a.y - b.y || across(a, b))) {
    const first = rows.at(-1)?.[0]
    const beside = first && one.y - first.y < ROW && (one.y === first.y || one.y < first.y + first.h)
    if (beside) rows.at(-1)!.push(one)
    else rows.push([one])
  }
  return new Map(rows.flatMap((row) => row.sort(across)).map(({ id }, at) => [id, at]))
}

const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

/** What an app in a card stands taller than the three lines its Markdown is counted as. */
const APP_OVER = APP_HEIGHT - 3 * 30

/** A line that opens an app's block, in a quote or a list as well as on its own. */
const APP_FENCE = /^[ \t>]*(?:(?:[-+*]|\d+[.)])[ \t>]+)*```[ \t]*app[ \t]*$/gm

/** A card's height is its words'; this is near enough to keep two from landing on each other. */
export const heightFor = (text: string): number => {
  const apps = text.match(APP_FENCE)?.length ?? 0
  return 60 + apps * APP_OVER + 30 * text.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / 45)), 0)
}

export function freeBox(doc: Y.Doc, beside: string | undefined, height: number, width = CARD_WIDTH): Box {
  const taken = boxes(doc)
  const near = (beside === undefined ? undefined : taken.get(beside)) ?? taken.values().next().value
  const box: Box = { x: near ? near.x + near.w + GAP : 0, y: near?.y ?? 0, w: width, h: height }
  for (let hit = [...taken.values()].find((other) => overlaps(box, other)); hit; ) {
    box.y = hit.y + hit.h + GAP / 2
    hit = [...taken.values()].find((other) => overlaps(box, other))
  }
  return box
}
