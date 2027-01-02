/** The ways on to the canvas for an app: dropped from the sidebar, dragged out of a card by its handle, and pasted. And the way back. */
import { EdgelessClipboardConfig } from '@blocksuite/affine/blocks/surface'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import type { BlockModel, BlockSnapshot, SliceSnapshot } from '@blocksuite/affine/store'
import { APP_BLOCK, type AppPlace } from '@hundredfold/gateway-events'
import { AppBlockComponent } from './block'
import type { AppDropMaker, Spot } from './drop'
import { drawnSize, FIRST, type Size } from './size'
import { placeIn } from './text'

/** Where in an app the pointer is as it is let go: on its bar, near the left end. */
const HELD = { x: 24, y: 16 }
const ON_PAGE = '[0,0,0,0]'

const boxed = (x: number, y: number, { width, height }: Size) => `[${Math.round(x)},${Math.round(y)},${width},${height}]`

/** Adds one in front of what is there. Nobody sees a block with no app in it. */
function addApp(std: BlockStdScope, place: AppPlace, xywh: string): string | undefined {
  const { surface, layer } = std.get(GfxControllerIdentifier)
  if (!surface || std.store.readonly) return undefined
  return std.store.addBlock(APP_BLOCK as never, { ...place, xywh, index: layer.generateIndex() } as never, surface)
}

/** An outline shows where it would stand. It goes straight on the canvas wherever it is let go, and never into a card. */
export const appDropOnCanvas: AppDropMaker = (std, host) => {
  const gfx = std.get(GfxControllerIdentifier)
  const outline = document.createElement('div')
  outline.className = 'note-app-outline'
  outline.hidden = true
  host.append(outline)
  const out = () => { outline.hidden = true }
  return {
    over({ x, y }) {
      const { zoom } = gfx.viewport
      Object.assign(outline.style, { left: `${x - HELD.x * zoom}px`, top: `${y - HELD.y * zoom}px`, width: `${FIRST.width * zoom}px`, height: `${FIRST.height * zoom}px` })
      outline.hidden = false
    },
    out,
    drop({ x, y }: Spot, place) {
      out()
      const [left = 0, top = 0] = gfx.viewport.toModelCoordFromClientCoord([x, y])
      std.store.captureSync()
      const made = addApp(std, place, boxed(left - HELD.x, top - HELD.y, FIRST))
      if (!made) return
      // The next key is the note's, and about what was just put there.
      std.host.focus({ preventScroll: true })
      std.event.active = true
      gfx.selection.set({ elements: [made], editing: false })
    },
    stop: () => outline.remove(),
  }
}

/** One that is copied from a canvas and pasted on one. One that is not plain is left out. */
export class AppPaste extends EdgelessClipboardConfig {
  static override readonly key = APP_BLOCK

  override createBlock(block: BlockSnapshot): string | null {
    const place = placeIn(block)
    const [x, y, width, height] = JSON.parse(String(block.props.xywh)) as unknown[]
    if (!place || typeof x !== 'number' || typeof y !== 'number') return null
    return addApp(this.std, place, boxed(x, y, drawnSize(width, height))) ?? null
  }
}

interface Dropped {
  content: { id: string; flavour: string }[]
}

/** The part of the editor's handle that puts what was dragged where it was let go. */
interface Handle {
  _dropToModel(what: SliceSnapshot, parent?: string, index?: number): Promise<Dropped | null | undefined>
}

const HANDLE = 'affine-drag-handle-widget'

/** As large as it is drawn now. */
function sizeNow(std: BlockStdScope, { id, props }: BlockSnapshot): Size {
  const drawn = std.view.getBlock(id)
  if (drawn instanceof AppBlockComponent) return drawnSize(drawn.place.offsetWidth, drawn.place.offsetHeight)
  const { width, height } = drawnSize(props.width, props.height)
  return { width: width || FIRST.width, height }
}

/** Puts a dragged app on the canvas or in a card, as one step to undo with the rest of the drop. */
function putDragged(std: BlockStdScope, block: BlockSnapshot, parent: BlockModel, before: BlockModel | null): void {
  const { store } = std
  const size = sizeNow(std, block)
  const [x = 0, y = 0] = JSON.parse(String(block.props.xywh)) as number[]
  const onCanvas = parent.flavour === 'affine:surface'
  const model = store.getModelById(block.id)
  const place = placeIn(block)
  if (!model) {
    // Out of another note.
    if (place && onCanvas) addApp(std, place, boxed(x, y, size))
    else if (place) store.addBlock(APP_BLOCK as never, { ...place, ...size } as never, parent, before ? parent.children.indexOf(before) : undefined)
    return
  }
  const leavesCanvas = !onCanvas && model.parent?.flavour === 'affine:surface'
  store.transact(() => {
    if (onCanvas) store.updateBlock(model, { xywh: boxed(x, y, size), index: std.get(GfxControllerIdentifier).layer.generateIndex() })
    else if (leavesCanvas) store.updateBlock(model, { xywh: ON_PAGE, ...size })
    store.moveBlocks([model], parent, before, before !== null)
  })
  if (onCanvas) std.get(GfxControllerIdentifier).selection.set({ elements: [model.id], editing: false })
}

/** The editor's handle would give an app the size of a link's card. */
export function appsByHandle(std: BlockStdScope): () => void {
  const { store, view } = std
  const keep = (widget: unknown) => {
    const handle = (widget as { _dragEventWatcher?: Handle } | null)?._dragEventWatcher
    if (!handle) return
    const drop = handle._dropToModel
    handle._dropToModel = async (what, parentId, index) => {
      const parent = parentId ? store.getModelById(parentId) : null
      const apps = what.content.filter(({ flavour }) => flavour === APP_BLOCK)
      if (!parent || !apps.length) return drop.call(handle, what, parentId, index)
      const before = index === undefined ? null : (parent.children[index] ?? null)
      const others = what.content.filter((block) => !apps.includes(block))
      if (others.length && parent.flavour !== 'affine:surface') return drop.call(handle, what, parentId, index)
      for (const app of apps) putDragged(std, app, parent, before)
      if (!others.length) return null
      const put = await drop.call(handle, { ...what, content: others }, parentId, index)
      // In the order they were asked for, as the editor goes by it.
      return put && { content: what.content.map(({ id }) => put.content.find((block) => block.id === id) ?? { id: '', flavour: '' }) }
    }
  }
  const root = store.root
  if (root) keep(view.getWidget(HANDLE, root.id))
  const added = view.viewUpdated.subscribe((change) => {
    if (change.type === 'widget' && change.method === 'add' && change.view.localName === HANDLE) keep(change.view)
  })
  return () => added.unsubscribe()
}
