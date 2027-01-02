/**
 * Which of the blocks a change says something of are no line of the note's: the canvas, a card, what stands straight on
 * the canvas, and an empty line that came or went with its card, where that card is on the canvas alone. It is told as
 * each part of the change is made, from the record, which holds what was added or removed as it was, and from the note
 * for what stands. A line with words is never one, so a part that finds words in a line says so, for what an earlier
 * part said of it while it was empty.
 */
import * as Y from "yjs"
import { childList, type Blocks } from "./change-tree.js"
import type { Added, ChangeRecord, Removed, Snap } from "./change-types.js"

const CANVAS = "affine:surface"
const CARD = "affine:note"
const LINES = new Set<unknown>(["affine:paragraph", "affine:list"])

export interface Told {
  things: string[]
  /** The lines that have words. */
  written: string[]
}

const within = (snap: Snap, key: string): Snap | undefined =>
  snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined

const plain = (snap: Snap, key: string): unknown => {
  const found = within(snap, key)
  return found?.kind === "json" ? found.value : undefined
}

const hasRuns = (text: Snap | undefined): boolean => text?.kind === "text" && text.runs.some(([, , items]) => items.length > 0)

export function toldApart({ steps }: ChangeRecord, ids: readonly string[], blocks: Blocks): Told {
  const held = new Map<string, Added | Removed>(steps.flatMap(({ added, removed }) => [...added, ...removed]).map((one) => [one.id, one]))
  // As the note has a block that stands, and as the record has one that is gone.
  const read = (id: string, key: string): unknown => {
    const standing = blocks.get(id)
    if (standing) return standing.get(key)
    const was = held.get(id)
    return was && plain(was.snap, key)
  }
  const hasWords = (id: string): boolean => {
    const standing = blocks.get(id)
    if (!standing) {
      const was = held.get(id)
      return !!was && hasRuns(within(was.snap, "prop:text"))
    }
    const text = standing.get("prop:text")
    return text instanceof Y.Text && text.length > 0
  }
  const onCanvas = (parent: string): boolean => read(parent, "sys:flavour") === CANVAS
  const cameWithCard = (id: string): boolean => {
    const card = held.get(id)?.place?.parent
    return !!card && held.has(card) && read(card, "sys:flavour") === CARD && read(card, "prop:displayMode") === "edgeless"
  }
  // Found only if asked for, as it looks through all of the note.
  let straight: Set<string> | undefined
  const standsStraight = (id: string): boolean =>
    (straight ??= new Set([...blocks.keys()].filter(onCanvas).flatMap((canvas) => childList(blocks, canvas)?.toArray() ?? []))).has(id)
  const isThing = (id: string): boolean => {
    const flavour = read(id, "sys:flavour")
    if (flavour === CARD || flavour === CANVAS) return true
    const place = held.get(id)?.place
    if (place && onCanvas(place.parent)) return true
    if (LINES.has(flavour)) return cameWithCard(id)
    // Only a block with a size on the canvas can stand there.
    return read(id, "prop:xywh") !== undefined && standsStraight(id)
  }
  const written = ids.filter((id) => LINES.has(read(id, "sys:flavour")) && hasWords(id))
  const lines = new Set(written)
  return { things: ids.filter((id) => !lines.has(id) && isThing(id)), written }
}
