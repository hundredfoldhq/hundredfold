/**
 * All of the editor that only a canvas needs. It is fetched when a note is first shown as one, so that a page costs
 * nothing for it.
 */
import { EdgelessSelectedRectViewExtension } from '@blocksuite/affine-widget-edgeless-selected-rect/view'
import { FrameViewExtension } from '@blocksuite/affine/blocks/frame/view'
import { BrushViewExtension } from '@blocksuite/affine/gfx/brush/view'
import { ConnectorViewExtension } from '@blocksuite/affine/gfx/connector/view'
import { NoteViewExtension as GfxNoteViewExtension } from '@blocksuite/affine/gfx/note/view'
import { PointerViewExtension } from '@blocksuite/affine/gfx/pointer/view'
import { ShapeViewExtension } from '@blocksuite/affine/gfx/shape/view'
import { EdgelessDraggingAreaViewExtension } from '@blocksuite/affine/widgets/edgeless-dragging-area/view'
import { FrameTitleViewExtension } from '@blocksuite/affine/widgets/frame-title/view'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { AppCanvasViewExtension, appsOnCanvas } from './app-block/canvas'
import { arrowHandlesFollow, arrowKeysMove, arrowsGoWithTheirEnds, canvasControls, canvasKeys, cardOnDoubleClick, framesKeepStillForUndo, showFirstCard, theNotesCardStays } from './canvas'
import { fieldsKeepTheirKeys, pressesDragNoText } from './canvas-input'
import { whatIsCopied } from './clip'
import { viewsFor } from './extensions'
import { LeftOutOfCanvas } from './left-out'

export { appDropOnCanvas } from './app-block/canvas'

export const canvasViews = viewsFor({
  tools: [PointerViewExtension, GfxNoteViewExtension, BrushViewExtension, ShapeViewExtension, ConnectorViewExtension, AppCanvasViewExtension],
  frame: [FrameViewExtension],
  titles: [FrameTitleViewExtension],
  overlays: [EdgelessSelectedRectViewExtension, EdgelessDraggingAreaViewExtension],
  leftOut: [LeftOutOfCanvas],
})

/** The canvas's bar, the card a double click makes, and where the canvas is first looked at. */
export function canvasOf(std: BlockStdScope, host: HTMLElement, viewOnly: boolean) {
  const stopCards = cardOnDoubleClick(std, host)
  const stopArrows = arrowsGoWithTheirEnds(std)
  const stopStays = theNotesCardStays(std)
  const stopCopies = whatIsCopied(std)
  const stopNudges = arrowKeysMove(std)
  const stopFields = fieldsKeepTheirKeys(std, host)
  const stopTextDrags = pressesDragNoText(std, host)
  const stopFrames = framesKeepStillForUndo(std)
  const stopHandles = arrowHandlesFollow(std)
  const stopApps = appsOnCanvas(std, host)
  const controls = canvasControls(std)
  let stopKeys = () => {}
  if (viewOnly) host.dataset.canvasViewOnly = ''
  // Once the canvas has its size and its card.
  const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
    showFirstCard(std)
    // Bound once the editor's own keys are, so that these are asked first. A canvas only looked at has no tools.
    if (!viewOnly && !std.store.readonly) stopKeys = canvasKeys(std, controls)
    // A finger that drags then moves the canvas, and one that taps selects nothing.
    if (viewOnly) controls.choose('hand')
  }))
  return { controls, stop: () => { cancelAnimationFrame(frame); stopCards(); stopStays(); stopCopies(); stopNudges(); stopFields(); stopTextDrags(); stopArrows(); stopFrames(); stopHandles(); stopApps(); stopKeys() } }
}
