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

/** What a dragged block is let go in, and what it stands before there, or null at the end. */
interface Into {
  parent: BlockModel
  before: BlockModel | null
}

/** Out of another note: the same app, and nothing else of its block. */
function addDragged(std: BlockStdScope, block: BlockSnapshot, { parent, before }: Into, xywh: string | null, size: Size): void {
  const place = placeIn(block)
  if (!place) return
  if (xywh) addApp(std, place, xywh)
  else std.store.addBlock(APP_BLOCK as never, { ...place, ...size } as never, parent, before ? parent.children.indexOf(before) : undefined)
}

/** Puts a dragged app on the canvas or in a card, as one step to undo with the rest of the drop. */
function putDragged(std: BlockStdScope, block: BlockSnapshot, into: Into): void {
  const { store } = std
  const { parent, before } = into
  const size = sizeNow(std, block)
  const [x = 0, y = 0] = JSON.parse(String(block.props.xywh)) as number[]
  const xywh = parent.flavour === 'affine:surface' ? boxed(x, y, size) : null
  const model = store.getModelById(block.id)
  if (!model) return addDragged(std, block, into, xywh, size)
  const { layer, selection } = std.get(GfxControllerIdentifier)
  store.transact(() => {
    if (xywh) store.updateBlock(model, { xywh, index: layer.generateIndex() })
    else if (model.parent?.flavour === 'affine:surface') store.updateBlock(model, { xywh: ON_PAGE, ...size })
    store.moveBlocks([model], parent, before, before !== null)
  })
  if (xywh) selection.set({ elements: [model.id], editing: false })
}

/** Takes the apps out of what is dropped, and has `drop` see to the rest. */
async function putApps(std: BlockStdScope, what: SliceSnapshot, into: Into, drop: (rest: SliceSnapshot) => Promise<Dropped | null | undefined>) {
  const apps = what.content.filter(({ flavour }) => flavour === APP_BLOCK)
  const others = what.content.filter((block) => !apps.includes(block))
  // With words among them they go into a card together, as the editor moves them.
  if (!apps.length || (others.length && into.parent.flavour !== 'affine:surface')) return drop(what)
  for (const app of apps) putDragged(std, app, into)
  if (!others.length) return null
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
