/**
 * Which of the blocks a change says something of are no line of the note's: the canvas, a card, what stands straight on
 * the canvas, and an empty line of a card that is on the canvas alone, which came or went with it. It is told as the
 * change is made, from the record, which holds what was added or removed as it was, and from the note for the rest.
 */
import { childList, type Blocks } from "./change-tree.js"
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
  const cameOrWentEmpty = ({ snap, place }: Added | Removed): boolean =>
    !!place && read(place.parent, "prop:displayMode") === "edgeless" && LINES.has(plain(snap, "sys:flavour")) && noWords(within(snap, "prop:text"))
  const onCanvas = (parent: string): boolean => read(parent, "sys:flavour") === CANVAS
  // Found only if asked for: it looks through all of the note, and no line stands straight on the canvas.
  let straight: Set<string> | undefined
  const standsStraight = (id: string): boolean =>
    (straight ??= new Set([...blocks.keys()].filter(onCanvas).flatMap((canvas) => childList(blocks, canvas)?.toArray() ?? []))).has(id)
  return ids.filter((id) => {
    const flavour = read(id, "sys:flavour")
    if (flavour === CARD || flavour === CANVAS) return true
    const moved = held.get(id)
    if (moved?.place && onCanvas(moved.place.parent)) return true
    return LINES.has(flavour) ? !!moved && cameOrWentEmpty(moved) : standsStraight(id)
  })
}
