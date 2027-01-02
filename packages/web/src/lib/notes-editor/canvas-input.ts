/**
 * Whose a key or a press is on the canvas: a field somebody is typing in keeps its own, and a press that draws leaves no
 * text selected behind it.
 */
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'

/** Where the event really happened: one from inside a component is otherwise seen as the component. */
const source = (event: Event) => event.composedPath()[0] as HTMLElement | undefined

const isInput = (at: HTMLElement | undefined): boolean => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement

/** Whether somebody is typing in a field just now: an input, or text that can be edited, the editor's own included. */
export function typingInAField(event: Event): boolean {
  const at = source(event)
  return isInput(at) || at?.isContentEditable === true
}

/**
 * A field in a bar, such as a size over a selection, keeps its keys, cut, copy and paste. The editor hears these on the
 * document and would act on what is selected on the canvas, so they stop short of it, after the field has had them.
 * The words of a block are the editor's own to hear.
 */
export function fieldsKeepTheirKeys(): () => void {
  const types = ['keydown', 'keyup', 'cut', 'copy', 'paste']
  const heard = (event: Event) => {
    const at = source(event)
    if (isInput(at) || (at?.isContentEditable && at.closest('editor-toolbar'))) event.stopPropagation()
  }
  for (const type of types) document.body.addEventListener(type, heard)
  return () => { for (const type of types) document.body.removeEventListener(type, heard) }
}

/**
 * A press on the canvas, outside words being edited, lets go of any text the page holds selected, and drags none: a
 * browser would take the next press on it for the start of its own drag, and the drawing would break off.
 */
export function pressesDragNoText(std: BlockStdScope, host: HTMLElement): () => void {
  const gfx = std.get(GfxControllerIdentifier)
  const inWords = (event: Event) => gfx.selection.editing && typingInAField(event)
  const pressed = (event: PointerEvent) => {
    if (!inWords(event) && !isInput(source(event))) document.getSelection()?.removeAllRanges()
  }
  const dragged = (event: DragEvent) => {
    // A handle that is made to be dragged is left to it.
    if (!inWords(event) && !source(event)?.closest?.('[draggable="true"]')) event.preventDefault()
  }
  const selecting = (event: Event) => {
    if (!gfx.selection.editing && !isInput(source(event))) event.preventDefault()
  }
  host.addEventListener('pointerdown', pressed, { capture: true })
  host.addEventListener('dragstart', dragged, { capture: true })
  host.addEventListener('selectstart', selecting, { capture: true })
  return () => {
    host.removeEventListener('pointerdown', pressed, { capture: true })
    host.removeEventListener('dragstart', dragged, { capture: true })
    host.removeEventListener('selectstart', selecting, { capture: true })
  }
}
