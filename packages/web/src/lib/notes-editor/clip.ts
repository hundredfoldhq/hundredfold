/**
 * What a copy or a cut of the canvas takes, worked out in one place. The editor opens every frame out, frames in frames
 * too, puts that list on the clipboard and, for a cut, removes the same list. A cut's list is less any card the page
 * shows, which stays. What is copied names nothing outside the list: a frame lists only what comes with it, and an
 * arrow's end on something left behind is a free end where it stood.
 */
import type { SurfaceBlockModel } from '@blocksuite/affine/blocks/surface'
import { NoteDisplayMode } from '@blocksuite/affine/model'
import type { BlockStdScope } from '@blocksuite/affine/std'

/** The key the editor keeps what was copied from a canvas under. */
const COPIED = 'blocksuite/surface'

type End = { id?: string; position?: unknown }

/** A block as a snapshot, or a thing drawn on the surface as itself. */
interface Taken {
  id: string
  flavour?: string
  type?: string
  props?: { childElementIds?: Record<string, boolean> }
  source?: End
  target?: End
}

/** A card the page shows: what is written there is the note itself. */
export const holdsThePage = (block: object | null | undefined): boolean => {
  const { flavour, props } = (block ?? {}) as { flavour?: string; props?: { displayMode?: NoteDisplayMode } }
  return flavour === 'affine:note' && props?.displayMode !== NoteDisplayMode.EdgelessOnly
}

function listedAlone(frame: Taken, there: ReadonlySet<string>): void {
  const listed = frame.props?.childElementIds
  if (listed) frame.props!.childElementIds = Object.fromEntries(Object.entries(listed).filter(([id]) => there.has(id)))
}

function endsAlone(std: BlockStdScope, arrow: Taken, there: ReadonlySet<string>): void {
  const surface = std.store.getModelsByFlavour('affine:surface')[0] as SurfaceBlockModel
  const drawn = surface.getElementById(arrow.id) as { absolutePath?: ArrayLike<number>[] } | null
  const path = drawn?.absolutePath
  if (!path) return
  const stood = (point: ArrayLike<number>) => ({ position: [point[0], point[1]] })
  if (arrow.source?.id && !there.has(arrow.source.id)) arrow.source = stood(path[0]!)
  if (arrow.target?.id && !there.has(arrow.target.id)) arrow.target = stood(path.at(-1)!)
}

function taken(std: BlockStdScope, list: Taken[], cut: boolean): Taken[] {
  const kept = cut ? list.filter((one) => !holdsThePage(std.store.getModelById(one.id))) : list
  const there = new Set(kept.map((one) => one.id))
  for (const one of kept) {
    if (one.flavour === 'affine:frame') listedAlone(one, there)
    if (one.type === 'connector') endsAlone(std, one, there)
  }
  return kept
}

/** Applied to the clipboard's data as the editor hands it over, for a key, a menu or a phone alike. */
export function whatIsCopied(std: BlockStdScope): () => void {
  const { clipboard } = std
  const write = clipboard.writeToClipboard
  // The editor asks for the write while the event is still being heard.
  let cut = false
  const heard = (event: Event) => {
    cut = event.type === 'cut'
    setTimeout(() => (cut = false))
  }
  for (const type of ['copy', 'cut']) document.addEventListener(type, heard, { capture: true })
  clipboard.writeToClipboard = (update) => {
    const cutting = cut
    return write.call(clipboard, async (items) => {
      const made = await update(items)
      const copied = made[COPIED]
      if (typeof copied !== 'string') return made
      const data = JSON.parse(copied) as { snapshot: Taken[] }
      return { ...made, [COPIED]: JSON.stringify({ ...data, snapshot: taken(std, data.snapshot, cutting) }) }
    })
  }
  return () => {
    for (const type of ['copy', 'cut']) document.removeEventListener(type, heard, { capture: true })
    clipboard.writeToClipboard = write
  }
}
