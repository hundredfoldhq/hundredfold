/** The ways on to the canvas for an app: dropped from the sidebar, dragged out of a card by its handle, and pasted. And the way back. */
import { EdgelessClipboardConfig, type SurfaceBlockModel } from '@blocksuite/affine/blocks/surface'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier, type GfxController, type GfxModel } from '@blocksuite/affine/std/gfx'
import type { BlockModel, BlockSnapshot, SliceSnapshot } from '@blocksuite/affine/store'
import { APP_BLOCK, type AppPlace } from '@hundredfold/gateway-events'
import { AppBlockComponent } from './block'
import type { AppDropMaker, Spot } from './drop'
import { drawnSize, FIRST, type Size } from './size'
import { placeIn } from './text'

/** Where in an app the pointer is as it is let go: on its bar, near the left end. */
const HELD = { x: 24, y: 16 }
const ON_PAGE = '[0,0,0,0]'
/** Between two let go together on the canvas. */
const APART = 20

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

/** Where a copied app stood and how large. Nothing for what is no place. */
function placeOn(xywh: unknown): { x: number; y: number; size: Size } | null {
  const [x, y, width, height] = String(xywh).replace(/^\[|\]$/g, '').split(',').map((part) => (part.trim() ? Number(part) : NaN))
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const size = drawnSize(width, height)
  return { x: x!, y: y!, size: { ...size, width: size.width || FIRST.width } }
}

/** One that is copied from a canvas and pasted on one. One that is not plain is left out. */
export class AppPaste extends EdgelessClipboardConfig {
  static override readonly key = APP_BLOCK

  override createBlock(block: BlockSnapshot): string | null {
    const place = placeIn(block)
    const at = placeOn(block.props.xywh)
    if (!place || !at) return null
    return addApp(this.std, place, boxed(at.x, at.y, at.size)) ?? null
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

/** What a dragged block is let go in, and what it stands before there, or null at the end. */
interface Into {
  parent: BlockModel
  before: BlockModel | null
}

/** Out of another note: the same app, and nothing else of its block. */
function addDragged(std: BlockStdScope, block: BlockSnapshot, { parent, before }: Into, xywh: string | null, size: Size): string | undefined {
  const place = placeIn(block)
  if (!place) return undefined
  if (xywh) return addApp(std, place, xywh)
  return std.store.addBlock(APP_BLOCK as never, { ...place, ...size } as never, parent, before ? parent.children.indexOf(before) : undefined)
}

/** Off the canvas: it is no longer in a frame or a group there, and arrows joined to it go, as they do when it is removed. */
function offCanvas({ surface }: GfxController, model: GfxModel): void {
  surface?.getGroup(model.id)?.removeChild(model)
  for (const arrow of (surface as SurfaceBlockModel | null)?.getConnectors(model.id) ?? []) surface!.deleteElement(arrow.id)
}

/** Puts a dragged app on the canvas, `below` where it was let go, or in a card, as one step to undo with the rest of the drop. */
function putDragged(std: BlockStdScope, block: BlockSnapshot, into: Into, below: number): { id: string | undefined; size: Size } {
  const { store } = std
  const { parent, before } = into
  const size = sizeNow(std, block)
  const [x = 0, y = 0] = JSON.parse(String(block.props.xywh)) as number[]
  const xywh = parent.flavour === 'affine:surface' ? boxed(x, y + below, size) : null
  const model = store.getModelById(block.id)
  if (!model) return { id: addDragged(std, block, into, xywh, size), size }
  const gfx = std.get(GfxControllerIdentifier)
  store.transact(() => {
    if (xywh) store.updateBlock(model, { xywh, index: gfx.layer.generateIndex() })
    else if (model.parent?.flavour === 'affine:surface') {
      offCanvas(gfx, model as BlockModel & GfxModel)
      store.updateBlock(model, { xywh: ON_PAGE, ...size })
    }
    store.moveBlocks([model], parent, before, before !== null)
  })
  return { id: model.id, size }
}

/** Each in its turn, the next on the canvas below the last, where they are then selected. Returns how far down they go. */
function putEach(std: BlockStdScope, apps: BlockSnapshot[], into: Into): number {
  const put: string[] = []
  let below = 0
  for (const app of apps) {
    const { id, size } = putDragged(std, app, into, below)
    if (!id) continue
    put.push(id)
    below += size.height + APART
  }
  if (put.length && into.parent.flavour === 'affine:surface') std.get(GfxControllerIdentifier).selection.set({ elements: put, editing: false })
  return below
}

/** The editor reads where a block goes from what is dropped, before and after it puts it there. */
function lower(block: BlockSnapshot, by: number): void {
  const [x = 0, y = 0, width = 0, height = 0] = JSON.parse(String(block.props.xywh)) as number[]
  block.props.xywh = boxed(x, y + by, { width, height })
}

/** Takes the apps out of what is dropped, and has `drop` see to the rest. */
async function putApps(std: BlockStdScope, what: SliceSnapshot, into: Into, drop: (rest: SliceSnapshot) => Promise<Dropped | null | undefined>) {
  const apps = what.content.filter(({ flavour }) => flavour === APP_BLOCK)
  const others = what.content.filter((block) => !apps.includes(block))
  // With words among them they go into a card together, as the editor moves them.
  if (!apps.length || (others.length && into.parent.flavour !== 'affine:surface')) return drop(what)
  const below = putEach(std, apps, into)
  if (!others.length) return null
  for (const other of others) lower(other, below)
  const put = await drop({ ...what, content: others })
  // In the order they were asked for, as the editor goes by it.
  return put && { content: what.content.map(({ id }) => put.content.find((block) => block.id === id) ?? { id: '', flavour: '' }) }
}

/** The editor's handle would give an app the size of a link's card. */
export function appsByHandle(std: BlockStdScope): () => void {
  const { store, view } = std
  const keep = (widget: unknown) => {
    const handle = (widget as { _dragEventWatcher?: Handle } | null)?._dragEventWatcher
    if (!handle) return
    const drop = handle._dropToModel
    handle._dropToModel = async (what, parentId, index) => {
      const rest = (blocks: SliceSnapshot) => drop.call(handle, blocks, parentId, index)
      const parent = parentId ? store.getModelById(parentId) : null
      return parent ? putApps(std, what, { parent, before: parent.children[index ?? -1] ?? null }, rest) : rest(what)
    }
  }
  const root = store.root
  if (root) keep(view.getWidget(HANDLE, root.id))
  const added = view.viewUpdated.subscribe((change) => {
    if (change.type === 'widget' && change.method === 'add' && change.view.localName === HANDLE) keep(change.view)
  })
  return () => added.unsubscribe()
}
