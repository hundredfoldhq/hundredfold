/**
 * What the screen's canvas bar does to the editor: picks its tool, colour and pen width, and zooms. The editor's own
 * bar of tools is not registered (see `extensions.ts`).
 */
import { EdgelessFrameManagerIdentifier, FrameTool } from '@blocksuite/affine/blocks/frame'
import { DefaultTool, EdgelessCRUDIdentifier, type SurfaceBlockModel } from '@blocksuite/affine/blocks/surface'
import { BrushTool, EraserTool } from '@blocksuite/affine/gfx/brush'
import { ConnectorTool } from '@blocksuite/affine/gfx/connector'
import { NoteTool } from '@blocksuite/affine/gfx/note'
import { PanTool } from '@blocksuite/affine/gfx/pointer'
import { ShapeTool } from '@blocksuite/affine/gfx/shape'
import { ConnectorMode, LineWidth, NoteDisplayMode, ShapeStyle, type ShapeName } from '@blocksuite/affine/model'
import { focusTextModel } from '@blocksuite/affine/rich-text'
import { EditPropsStore } from '@blocksuite/affine/shared/services'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { Bound } from '@blocksuite/affine/global/gfx'
import { effect } from '@preact/signals-core'
import { CANVAS_INKS, type CanvasColour } from './canvas-inks'
import { AppKeys } from './app-block/keys'
import { typingInAField } from './canvas-input'
import { holdsThePage } from './clip'

export type ShapeKind = 'rect' | 'ellipse' | 'diamond'
export type CanvasTool = 'select' | 'hand' | 'card' | 'shape' | 'arrow' | 'pen' | 'eraser' | 'frame'
export const PEN_WIDTHS = [LineWidth.Two, LineWidth.Six, LineWidth.Twelve] as const

export interface CanvasState {
  tool: CanvasTool
  shape: ShapeKind
  colour: CanvasColour
  penWidth: number
  /** 1 is the size things were drawn at. */
  zoom: number
}

export interface CanvasControls {
  state(): CanvasState
  onChange(listener: () => void): () => void
  choose(tool: CanvasTool): void
  setShape(shape: ShapeKind): void
  setColour(colour: CanvasColour): void
  setPenWidth(width: number): void
  zoomBy(factor: number): void
  fit(): void
  /** Brings the block to the middle of the view, whichever card it is in, or the thing on the canvas itself. */
  show(id: string): void
}

const TOOL_NAMES: Record<string, CanvasTool> = {
  default: 'select',
  pan: 'hand',
  'affine:note': 'card',
  shape: 'shape',
  connector: 'arrow',
  brush: 'pen',
  eraser: 'eraser',
  frame: 'frame',
}

/** Each kind of shape the editor keeps a look for: the bar's three, and two more that a shape's own arrows offer. */
const SHAPES = ['rect', 'ellipse', 'diamond', 'triangle', 'roundedRect'] as const

/** What is drawn next takes these, whatever the editor would have given it. */
function record(std: BlockStdScope, colour: CanvasColour, penWidth: number): void {
  const props = std.get(EditPropsStore)
  const value = CANVAS_INKS[colour]
  // No fill, so that what is shown under the pointer is the outline that will be drawn. Words typed in it take the
  // same pair: the editor's own is one dark ink for both grounds.
  for (const shape of SHAPES) props.recordLastProps(`shape:${shape}`, { fillColor: 'transparent', strokeColor: value, color: value, filled: false, shapeStyle: ShapeStyle.General })
  props.recordLastProps('connector', { stroke: value, mode: ConnectorMode.Curve })
  props.recordLastProps('brush', { color: value, lineWidth: penWidth as LineWidth })
}

function chooser(std: BlockStdScope, shape: () => ShapeKind): (tool: CanvasTool) => void {
  const { tool } = std.get(GfxControllerIdentifier)
  const choices: Record<CanvasTool, () => void> = {
    select: () => tool.setTool(DefaultTool),
    hand: () => tool.setTool(PanTool, { panning: false }),
    card: () => tool.setTool(NoteTool, { childFlavour: 'affine:paragraph', childType: 'text', tip: 'Card' }),
    shape: () => {
      tool.setTool(ShapeTool, { shapeName: shape() as ShapeName })
      // The outline of what would be drawn follows the pointer, and stands in the corner until it has been here.
      const { x, y } = tool.lastMouseViewPos$.peek()
      if (!x && !y) tool.get(ShapeTool).clearOverlay()
    },
    arrow: () => tool.setTool(ConnectorTool, { mode: ConnectorMode.Curve }),
    pen: () => tool.setTool(BrushTool),
    eraser: () => tool.setTool(EraserTool),
    frame: () => tool.setTool(FrameTool),
  }
  return (next) => choices[next]()
}

export function canvasControls(std: BlockStdScope): CanvasControls {
  const gfx = std.get(GfxControllerIdentifier)
  let shape: ShapeKind = 'rect'
  let colour: CanvasColour = 'grey'
  let penWidth: number = LineWidth.Six
  const listeners = new Set<() => void>()
  const tell = () => { for (const listener of listeners) listener() }
  const choose = chooser(std, () => shape)
  const current = (): CanvasTool => TOOL_NAMES[gfx.tool.currentToolName$.peek()] ?? 'select'
  record(std, colour, penWidth)
  return {
    state: () => ({ tool: current(), shape, colour, penWidth, zoom: gfx.viewport.zoom }),
    onChange(listener) {
      listeners.add(listener)
      // A key picks a tool too, and the wheel zooms.
      const stopTool = effect(() => { void gfx.tool.currentToolName$.value; listener() })
      const zoomed = gfx.viewport.viewportUpdated.subscribe(() => listener())
      return () => {
        listeners.delete(listener)
        stopTool()
        zoomed.unsubscribe()
      }
    },
    choose,
    setShape(next) { shape = next; choose('shape'); tell() },
    setColour(next) { colour = next; record(std, colour, penWidth); tell() },
    setPenWidth(next) { penWidth = next; record(std, colour, penWidth); tell() },
    zoomBy: (factor) => gfx.viewport.setZoom(gfx.viewport.zoom * factor, undefined, false),
    fit: () => gfx.fitToScreen({ smooth: false }),
    show: (block) => showOnCanvas(std, block),
  }
}

function cardOf(std: BlockStdScope, block: string) {
  let model = std.store.getModelById(block)
  while (model && model.flavour !== 'affine:note') model = std.store.getParent(model)
  return model as { xywh?: string } | null
}

/** A frame is named at its top left, so one too large for the view is shown from there. */
function lookAt(thing: { xywh: string; flavour?: string }, view: { width: number; height: number }, zoom: number): [number, number] {
  const [x, y, width, height] = JSON.parse(thing.xywh) as [number, number, number, number]
  if (thing.flavour !== 'affine:frame') return [x + width / 2, y + height / 2]
  return [x + Math.min(width / 2, view.width / zoom / 2 - 32), y + Math.min(height / 2, view.height / zoom / 2 - 96)]
}

/**
 * No smaller than it was, and larger where the view is wide enough to show the thing larger, up to the size it was
 * written at: a phone's first view of a canvas is too small to read a card in. A frame keeps the zoom there is.
 */
function readableZoom(thing: { xywh: string; flavour?: string }, view: { width: number; zoom: number }): number {
  const [, , width] = JSON.parse(thing.xywh) as [number, number, number, number]
  const fits = thing.flavour === 'affine:frame' ? 0 : (view.width - 32) / width
  return Math.min(1, Math.max(view.zoom, fits))
}

/** A card far from the view is not drawn, so the view goes to the card first and then to the line in it. */
function showOnCanvas(std: BlockStdScope, block: string): void {
  const gfx = std.get(GfxControllerIdentifier)
  const view = gfx.viewport
  const card = cardOf(std, block)
  const thing = (card ?? gfx.getElementById(block)) as { xywh?: string; flavour?: string } | null
  if (!thing?.xywh) return
  const zoom = readableZoom(thing as { xywh: string }, view)
  const [middle, down] = lookAt(thing as { xywh: string }, view, zoom)
  view.setViewport(zoom, [middle, down], false)
  if (!card) return
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const line = std.host.querySelector(`[data-block-id="${CSS.escape(block)}"]`)?.getBoundingClientRect()
    if (!line?.height) return
    const shown = std.host.getBoundingClientRect()
    const below = line.top + line.height / 2 - (shown.top + shown.height / 2)
    view.setViewport(zoom, [middle, view.center.y + below / zoom], false)
  }))
}

type Placed = { xywh?: string; children?: { flavour: string; text?: { length: number } }[]; props?: { displayMode?: NoteDisplayMode } }

const onCanvas = (thing: object): boolean => (thing as Placed).props?.displayMode !== NoteDisplayMode.DocOnly

const written = (card: Placed): boolean => !!card.children?.some((line) => line.flavour !== 'affine:paragraph' || !!line.text?.length)

/**
 * The note's own card at the top of the view, as large as it was written where the view is wide enough. Where the
 * canvas has no card with anything in it but does have other things, all of them, wherever they are.
 */
export function showFirstCard(std: BlockStdScope): void {
  const gfx = std.get(GfxControllerIdentifier)
  const card = std.store.getModelsByFlavour('affine:note').find(onCanvas) as Placed | undefined
  const things = gfx.gfxElements.filter(onCanvas)
  if (!card?.xywh || (!written(card) && things.length > 1)) {
    if (things.length) gfx.fitToScreen({ bounds: things.map((thing) => Bound.deserialize(thing.xywh)), smooth: false, padding: [0, 0, 0, 0] })
    return
  }
  const [x, y, width] = JSON.parse(card.xywh) as [number, number, number, number]
  const view = gfx.viewport
  const zoom = Math.min(1, (view.width - 32) / width)
  view.setViewport(zoom, [x + width / 2, y + view.height / 2 / zoom - 48], false)
}

/**
 * An arrow goes with what it is joined to. The editor sees to that for what is selected, but not for what a frame
 * takes with it, which would leave arrows naming things that are gone.
 */
export function arrowsGoWithTheirEnds(std: BlockStdScope): () => void {
  const { store } = std
  const surface = store.getModelsByFlavour('affine:surface')[0] as SurfaceBlockModel | undefined
  if (!surface) return () => {}
  const { deleteElement } = surface
  const { deleteBlock } = store
  const takeArrows = (id: string) => {
    for (const arrow of surface.getConnectors(id)) deleteElement.call(surface, arrow.id)
  }
  surface.deleteElement = (id) => {
    takeArrows(id)
    deleteElement.call(surface, id)
  }
  store.deleteBlock = (model, options) => {
    const id = typeof model === 'string' ? model : model.id
    takeArrows(id)
    deleteBlock.call(store, model, options)
  }
  return () => {
    surface.deleteElement = deleteElement
    store.deleteBlock = deleteBlock
  }
}

const NUDGES: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

type Moved = { xywh: string; isLocked(): boolean; descendantElements?: Moved[]; moveTo?(bound: Bound): void }

/** Whether a key is the canvas's to hear: not with a modifier, nor while something is typed in, nor an app's. */
function canvasHears(std: BlockStdScope, event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey || !std.event.active || std.getOptional(AppKeys)?.holds(event)) return false
  return !std.get(GfxControllerIdentifier).selection.editing && !typingInAField(event)
}

/** Whether it is one to move things by, too: pressed on the canvas, of a note that may be written. */
function forTheCanvas(std: BlockStdScope, event: KeyboardEvent): boolean {
  const at = event.target as Element
  return canvasHears(std, event) && !std.store.readonly && (at === document.body || std.host.contains(at))
}

/** Moves them, and what is in the frames among them, as one change. */
function nudge(std: BlockStdScope, chosen: Moved[], [x, y]: readonly [number, number]): void {
  std.store.transact(() => {
    for (const thing of new Set(chosen.flatMap((one) => [one, ...(one.descendantElements ?? [])]))) {
      const bound = Bound.deserialize(thing.xywh)
      bound.x += x
      bound.y += y
      // An arrow's ends go with it.
      thing.moveTo?.(bound)
      thing.xywh = bound.serialize()
    }
  })
}

/**
 * The arrow keys move what is chosen, by ten with Shift. The editor moves a card or a frame outside any step of the
 * history, so that neither could be undone: the move is made here instead.
 */
export function arrowKeysMove(std: BlockStdScope): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  const heard = (event: KeyboardEvent) => {
    const by = NUDGES[event.key]
    if (!by || !forTheCanvas(std, event)) return
    const chosen = gfx.selection.selectedElements as unknown as Moved[]
    if (!chosen.length) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 10 : 1
    if (!chosen.some((thing) => thing.isLocked())) nudge(std, chosen, [by[0] * step, by[1] * step])
  }
  document.addEventListener('keydown', heard, { capture: true })
  return () => document.removeEventListener('keydown', heard, { capture: true })
}

/** What is chosen, with everything in the frames that are, and in the frames in those. */
function chosenAndWithin(std: BlockStdScope): Set<string> {
  const chosen = std.get(GfxControllerIdentifier).selection.selectedElements as Array<{ id: string; descendantElements?: { id: string }[] }>
  return new Set(chosen.flatMap((thing) => [thing.id, ...(thing.descendantElements ?? []).map((one) => one.id)]))
}

/**
 * The editor gathers a card's arrows to remove with it before it asks for the card. `spare` is told of a card that
 * stays, and keeps its arrows, save those being removed themselves.
 */
function arrowsStayWithTheirCard(std: BlockStdScope) {
  const surface = std.store.getModelsByFlavour('affine:surface')[0] as SurfaceBlockModel | undefined
  const deleteElement = surface?.deleteElement
  const spared = new Set<string>()
  if (surface) surface.deleteElement = (id) => { if (!spared.has(id)) deleteElement!.call(surface, id) }
  // What is being removed: the list handed over, as by the eraser, which chooses nothing, or else what is chosen.
  const crud = std.get(EdgelessCRUDIdentifier)
  const { deleteElements } = crud
  let handed: Set<string> | undefined
  crud.deleteElements = (elements) => {
    handed = new Set(elements.map((thing) => thing.id))
    deleteElements.call(crud, elements)
    handed = undefined
  }
  return {
    spare(card: string) {
      const going = handed ?? chosenAndWithin(std)
      for (const arrow of surface?.getConnectors(card) ?? []) {
        // Not one that is being removed itself, or whose other end is.
        if (![arrow.id, arrow.source.id, arrow.target.id].some((id) => id && id !== card && going.has(id))) spared.add(arrow.id)
      }
      queueMicrotask(() => spared.clear())
    },
    stop() {
      crud.deleteElements = deleteElements
      if (surface) surface.deleteElement = deleteElement!
    },
  }
}

/**
 * A card the page shows holds what is written in the note, so the canvas cannot remove it: not by a key, the eraser, a
 * menu, a cut or a frame's removal. The arrows on a card that stays, stay too (what a cut copies is in `clip.ts`). A
 * card made here is for the canvas alone, a copy of that one as well, which would otherwise say everything twice on the
 * page. Installed after `arrowsGoWithTheirEnds`, so that it is asked first.
 */
export function theNotesCardStays(std: BlockStdScope): () => void {
  const { store } = std
  const { deleteBlock } = store
  const history = store.history.undoManager
  const arrows = arrowsStayWithTheirCard(std)
  store.deleteBlock = (model, options) => {
    const block = typeof model === 'string' ? store.getModelById(model) : model
    if (block && holdsThePage(block)) {
      // The eraser fades what it is about to take.
      const drawn = std.view.getBlock(block.id)
      if (drawn) drawn.style.opacity = '1'
      arrows.spare(block.id)
      return
    }
    deleteBlock.call(store, model, options)
  }
  const made = store.slots.blockUpdated.subscribe((event) => {
    if (event.type !== 'add' || !event.isLocal || event.flavour !== 'affine:note' || history.undoing || history.redoing) return
    // Once what is making it is done with it.
    queueMicrotask(() => {
      const card = store.getModelById(event.id)
      if (card && holdsThePage(card)) store.updateBlock(card, { displayMode: NoteDisplayMode.EdgelessOnly })
    })
  })
  return () => {
    made.unsubscribe()
    store.deleteBlock = deleteBlock
    arrows.stop()
  }
}

/**
 * Undo and redo put a frame's list of what is in it back as it was. The editor would also list what comes back and
 * lies over a frame, and a new change after an undo leaves nothing to redo.
 */
export function framesKeepStillForUndo(std: BlockStdScope): () => void {
  const frames = std.get(EdgelessFrameManagerIdentifier)
  const history = std.store.history.undoManager
  const { addElementsToFrame } = frames
  // The editor looks at a shape or an arrow that has come back a tick after the undo that brought it.
  let restored = false
  const popped = () => {
    restored = true
    queueMicrotask(() => { restored = false })
  }
  history.on('stack-item-popped', popped)
  frames.addElementsToFrame = (frame, elements) => {
    if (!restored && !history.undoing && !history.redoing) addElementsToFrame.call(frames, frame, elements)
  }
  return () => {
    history.off('stack-item-popped', popped)
    frames.addElementsToFrame = addElementsToFrame
  }
}

/**
 * The handles of a selected arrow follow its ends. Where somebody else moves what it is joined to, the arrow is drawn
 * again but nothing about the arrow itself has changed, so its handles are told to look again.
 */
export function arrowHandlesFollow(std: BlockStdScope): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  let frame = 0
  const look = () => {
    const [selected, more] = gfx.selection.selectedElements
    if (!selected || more || !('source' in selected)) return
    // The box around it and the bar over it, and then the two handles, which are drawn apart from them.
    gfx.selection.slots.updated.next(gfx.selection.surfaceSelections)
    type Drawn = Element & { requestUpdate?(): void }
    const widget = std.host.querySelector('edgeless-selected-rect')
    widget?.shadowRoot?.querySelector<Drawn>('edgeless-connector-handle')?.requestUpdate?.()
  }
  // Once the arrow has been drawn again.
  const moved = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(look)
  }
  const elements = gfx.surface?.elementUpdated.subscribe(({ local }) => { if (!local) moved() })
  const blocks = std.store.slots.blockUpdated.subscribe(moved)
  return () => {
    cancelAnimationFrame(frame)
    elements?.unsubscribe()
    blocks.unsubscribe()
  }
}

/** The letters the editor takes for the canvas's tools and what is selected on it. */
const CANVAS_LETTERS = new Set(['v', 't', 'c', 'h', 'n', 'p', 's', 'e', 'k', 'f'])

/**
 * While the canvas hears keys, its letters are its own: the app binds some of them too, and `N` would leave the note
 * for a new chat. The editor listens on the document and the app further out, so this, on the document after the
 * editor, runs between the two. It also makes good two keys: `S` picks the shape, which the editor leaves to a bar of
 * tools that is not registered, and the highlighter Shift-P picks is not offered, so the pointer comes back.
 */
export function canvasKeys(std: BlockStdScope, controls: CanvasControls): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  const heard = (event: KeyboardEvent) => {
    const letter = event.key.toLowerCase()
    if (!canvasHears(std, event) || !CANVAS_LETTERS.has(letter)) return
    event.stopPropagation()
    if (letter === 's' && !event.shiftKey) controls.choose('shape')
    if (gfx.tool.currentToolName$.peek() === 'highlighter') controls.choose('select')
  }
  document.addEventListener('keydown', heard)
  return () => document.removeEventListener('keydown', heard)
}

/** A double click on nothing makes a card to type in: there is no loose text to make. */
export function cardOnDoubleClick(std: BlockStdScope, host: HTMLElement): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  const heard = (event: MouseEvent) => {
    if (std.store.readonly || gfx.tool.currentToolName$.peek() !== DefaultTool.toolName || gfx.selection.editing) return
    const bounds = host.getBoundingClientRect()
    const [x, y] = gfx.viewport.toModelCoord(event.clientX - bounds.left, event.clientY - bounds.top)
    if (gfx.getElementByPoint(x, y)) return
    event.stopPropagation()
    std.store.captureSync()
    const page = std.store.root!.id
    const card = std.get(EdgelessCRUDIdentifier).addBlock('affine:note', { xywh: `[${x - 24},${y - 32},448,92]`, displayMode: NoteDisplayMode.EdgelessOnly }, page)
    const line = std.store.addBlock('affine:paragraph', {}, card)
    // Once the card is drawn, and no longer masked.
    requestAnimationFrame(() => {
      gfx.selection.set({ elements: [card], editing: true })
      requestAnimationFrame(() => focusTextModel(std, line))
    })
  }
  host.addEventListener('dblclick', heard, { capture: true })
  return () => host.removeEventListener('dblclick', heard, { capture: true })
}
