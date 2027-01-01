/**
 * What the screen's canvas bar does to the editor: picks its tool, colour and pen width, and zooms. The editor's own
 * bar of tools is not registered (see `extensions.ts`).
 */
import { FrameTool } from '@blocksuite/affine/blocks/frame'
import { DefaultTool, EdgelessCRUDIdentifier } from '@blocksuite/affine/blocks/surface'
import { BrushTool, EraserTool } from '@blocksuite/affine/gfx/brush'
import { ConnectorTool } from '@blocksuite/affine/gfx/connector'
import { NoteTool } from '@blocksuite/affine/gfx/note'
import { PanTool } from '@blocksuite/affine/gfx/pointer'
import { ShapeTool } from '@blocksuite/affine/gfx/shape'
import { ConnectorMode, DefaultTheme, LineWidth, ShapeStyle, type ShapeName } from '@blocksuite/affine/model'
import { focusTextModel } from '@blocksuite/affine/rich-text'
import { EditPropsStore } from '@blocksuite/affine/shared/services'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { effect } from '@preact/signals-core'

export type ShapeKind = 'rect' | 'ellipse' | 'diamond'
export type CanvasTool = 'select' | 'hand' | 'card' | 'shape' | 'arrow' | 'pen' | 'eraser' | 'frame'
/** The few colours of our palette a new shape, arrow or stroke may have. */
export const CANVAS_COLOURS = ['grey', 'blue', 'green', 'yellow', 'red'] as const
export type CanvasColour = (typeof CANVAS_COLOURS)[number]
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

const SHAPES: ShapeKind[] = ['rect', 'ellipse', 'diamond']

const paletteName = (colour: CanvasColour) => (colour.charAt(0).toUpperCase() + colour.slice(1)) as 'Grey'

/** What is drawn next takes these, whatever the editor would have given it. */
function record(std: BlockStdScope, colour: CanvasColour, penWidth: number): void {
  const props = std.get(EditPropsStore)
  const value = DefaultTheme.StrokeColorShortMap[paletteName(colour)]
  for (const shape of SHAPES) props.recordLastProps(`shape:${shape}`, { fillColor: value, strokeColor: value, filled: false, shapeStyle: ShapeStyle.General })
  props.recordLastProps('connector', { stroke: value, mode: ConnectorMode.Curve })
  props.recordLastProps('brush', { color: value, lineWidth: penWidth as LineWidth })
}

function chooser(std: BlockStdScope, shape: () => ShapeKind): (tool: CanvasTool) => void {
  const { tool } = std.get(GfxControllerIdentifier)
  const choices: Record<CanvasTool, () => void> = {
    select: () => tool.setTool(DefaultTool),
    hand: () => tool.setTool(PanTool, { panning: false }),
    card: () => tool.setTool(NoteTool, { childFlavour: 'affine:paragraph', childType: 'text', tip: 'Card' }),
    shape: () => tool.setTool(ShapeTool, { shapeName: shape() as ShapeName }),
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
  }
}

/** The note's own card at the top of the view, as large as it was written where the view is wide enough. */
export function showFirstCard(std: BlockStdScope): void {
  const gfx = std.get(GfxControllerIdentifier)
  const card = std.store.getModelsByFlavour('affine:note')[0] as { xywh?: string } | undefined
  if (!card?.xywh) return
  const [x, y, width] = JSON.parse(card.xywh) as [number, number, number, number]
  const view = gfx.viewport
  const zoom = Math.min(1, (view.width - 32) / width)
  view.setViewport(zoom, [x + width / 2, y + view.height / 2 / zoom - 48], false)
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
    const card = std.get(EdgelessCRUDIdentifier).addBlock('affine:note', { xywh: `[${x - 24},${y - 32},448,92]` }, page)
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
