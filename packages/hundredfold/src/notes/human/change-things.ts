/**
 * Which of the blocks a change says something of are no line of the note's: the canvas, a card, what stands straight on
 * the canvas, and an empty line of a card that is on the canvas alone, which came or went with it. It is told as the
 * change is made, from the record, which holds what was added or removed as it was, and from the note for the rest.
 */
import { childList, flavourOf, type Blocks } from "./change-tree.js"
import type { Added, ChangeRecord, Removed, Snap } from "./change-types.js"

const CANVAS = "affine:surface"
const CARD = "affine:note"
const LINES = new Set<unknown>(["affine:paragraph", "affine:list"])

const within = (snap: Snap, key: string): Snap | undefined =>
  snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined

const plain = (snap: Snap, key: string): unknown => {
  const found = within(snap, key)
  return found?.kind === "json" ? found.value : undefined
}

const noWords = (text: Snap | undefined): boolean => !text || (text.kind === "text" && text.runs.every(([, , items]) => !items.length))

export function thingsOf({ steps }: ChangeRecord, ids: readonly string[], blocks: Blocks): string[] {
  const held = new Map<string, Added | Removed>(steps.flatMap(({ added, removed }) => [...added, ...removed]).map((one) => [one.id, one]))
  // As the note has a block that stands, and as the record has one that is gone.
  const read = (id: string, key: string): unknown => {
    const standing = blocks.get(id)
    if (standing) return standing.get(key)
    const was = held.get(id)
    return was && plain(was.snap, key)
  }
  const surfaces = [...blocks.keys()].filter((id) => flavourOf(blocks.get(id)) === CANVAS)
  const straight = new Set(surfaces.flatMap((id) => childList(blocks, id)?.toArray() ?? []))
  const cameOrWentEmpty = ({ snap, place }: Added | Removed): boolean =>
    !!place && read(place.parent, "prop:displayMode") === "edgeless" && LINES.has(plain(snap, "sys:flavour")) && noWords(within(snap, "prop:text"))
  return ids.filter((id) => {
    const flavour = read(id, "sys:flavour")
    if (flavour === CARD || flavour === CANVAS || straight.has(id)) return true
    const moved = held.get(id)
    return !!moved && ((!!moved.place && surfaces.includes(moved.place.parent)) || cameOrWentEmpty(moved))
  })
}
