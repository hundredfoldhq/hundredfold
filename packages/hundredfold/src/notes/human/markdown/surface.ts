/** What is on the canvas itself: shapes, frames, loose text, groups, custom apps, and the arrows between things. */
import * as Y from "yjs"
import { APP_BLOCK, appPlace, type AppPlace } from "../../../shared/gateway-events.js"
import { childrenOf, flavourOf, idOf, surfaceOf, textOf, type YBlock } from "./note.js"

export type YElement = Y.Map<unknown>

export function elementsOf(doc: Y.Doc): Y.Map<YElement> | null {
  const box = surfaceOf(doc)?.get("prop:elements")
  const value = box instanceof Y.Map ? box.get("value") : null
  return value instanceof Y.Map ? (value as Y.Map<YElement>) : null
}

/** Canvas words: a text that can be edited in place, or a block's plain property. */
export type Words = { name: string } & ({ text: Y.Text } | { block: YBlock; prop: string })

export interface Arrow {
  id: string
  /** The ids of what it joins. */
  from: string
  to: string
  element: YElement
}

const endOf = (element: YElement, side: "source" | "target"): string | null => {
  const end = element.get(side)
  const id = end instanceof Y.Map ? end.get("id") : (end as { id?: unknown } | undefined)?.id
  return typeof id === "string" ? id : null
}

const sorted = <T extends { id: string } | { name: string }>(list: T[]): T[] => {
  const key = (item: T): string => ("name" in item ? item.name : item.id)
  return list.sort((a, b) => (key(a) < key(b) ? -1 : 1))
}

export function arrows(doc: Y.Doc): Arrow[] {
  const found: Arrow[] = []
  for (const [id, element] of elementsOf(doc) ?? []) {
    if (element.get("type") !== "connector") continue
    const [from, to] = [endOf(element, "source"), endOf(element, "target")]
    if (from && to) found.push({ id, from, to, element })
  }
  return sorted(found)
}

function elementWords(doc: Y.Doc): Words[] {
  const found: Words[] = []
  for (const [name, element] of elementsOf(doc) ?? []) {
    // An arrow between two things is an arrow line. One with a loose end has only its label to say.
    if (element.get("type") === "connector" && endOf(element, "source") && endOf(element, "target")) continue
    const text = element.get("text") ?? element.get("title")
    if (text instanceof Y.Text && text.length > 0) found.push({ name, text })
  }
  return sorted(found)
}

const BLOCK_WORDS: Record<string, string> = {
  "affine:frame": "prop:title",
  "affine:image": "prop:caption",
  "affine:attachment": "prop:name",
}

/** Frames, and pictures and files put straight on the canvas. */
function blockWords(doc: Y.Doc): Words[] {
  const surface = surfaceOf(doc)
  return (surface ? childrenOf(doc, surface) : []).flatMap((block): Words[] => {
    const prop = BLOCK_WORDS[flavourOf(block)]
    if (!prop) return []
    const text = textOf(block, prop)
    if (text) return text.length ? [{ name: idOf(block), text }] : []
    return block.get(prop) ? [{ name: idOf(block), block, prop }] : []
  })
}

export const canvasWords = (doc: Y.Doc): Words[] => [...blockWords(doc), ...elementWords(doc)]

/** Custom apps put straight on the canvas, whatever they name. */
export function appBlocks(doc: Y.Doc): YBlock[] {
  const surface = surfaceOf(doc)
  return (surface ? childrenOf(doc, surface) : []).filter((block) => flavourOf(block) === APP_BLOCK)
}

export interface CanvasApp {
  id: string
  block: YBlock
  place: AppPlace
}

/** Those the canvas block has a line for: one whose app, path or part is not plain has none. */
export function canvasApps(doc: Y.Doc): CanvasApp[] {
  const found = appBlocks(doc).flatMap((block) => {
    const place = appPlace(block.get("prop:app"), block.get("prop:path"), block.get("prop:part"))
    return place ? [{ id: idOf(block), block, place }] : []
  })
  return sorted(found)
}
