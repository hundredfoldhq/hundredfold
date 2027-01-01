/**
 * All of the editor that only a canvas needs. It is fetched when a note is first shown as one, so that a page costs
 * nothing for it.
 */
import { EdgelessSelectedRectViewExtension } from '@blocksuite/affine-widget-edgeless-selected-rect/view'
import { FrameViewExtension } from '@blocksuite/affine/blocks/frame/view'
import { SurfaceViewExtension } from '@blocksuite/affine/blocks/surface/view'
import { BrushViewExtension } from '@blocksuite/affine/gfx/brush/view'
import { ConnectorViewExtension } from '@blocksuite/affine/gfx/connector/view'
import { NoteViewExtension as GfxNoteViewExtension } from '@blocksuite/affine/gfx/note/view'
import { PointerViewExtension } from '@blocksuite/affine/gfx/pointer/view'
import { ShapeViewExtension } from '@blocksuite/affine/gfx/shape/view'
import { EdgelessDraggingAreaViewExtension } from '@blocksuite/affine/widgets/edgeless-dragging-area/view'
import { FrameTitleViewExtension } from '@blocksuite/affine/widgets/frame-title/view'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { arrowsGoWithTheirEnds, canvasControls, cardOnDoubleClick, framesKeepStillForUndo, showFirstCard } from './canvas'
import { viewsFor } from './extensions'

export const canvasViews = viewsFor({
  tools: [PointerViewExtension, GfxNoteViewExtension, BrushViewExtension, ShapeViewExtension, ConnectorViewExtension],
  frame: [FrameViewExtension],
  surface: [SurfaceViewExtension],
  titles: [FrameTitleViewExtension],
  overlays: [EdgelessSelectedRectViewExtension, EdgelessDraggingAreaViewExtension],
})

/** The canvas's bar, the card a double click makes, and where the canvas is first looked at. */
export function canvasOf(std: BlockStdScope, host: HTMLElement, viewOnly: boolean) {
  const stopCards = cardOnDoubleClick(std, host)
  const stopArrows = arrowsGoWithTheirEnds(std)
  const stopFrames = framesKeepStillForUndo(std)
  const controls = canvasControls(std)
  if (viewOnly) host.dataset.canvasViewOnly = ''
  // Once the canvas has its size and its card.
  const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
    showFirstCard(std)
    // A finger that drags then moves the canvas, and one that taps selects nothing.
    if (viewOnly) controls.choose('hand')
  }))
  return { controls, stop: () => { cancelAnimationFrame(frame); stopCards(); stopArrows(); stopFrames() } }
}
