/**
 * Holds a read-only note still. The editor marks its store read-only and its text fields heed that, but many of its
 * key bindings and pop-up editors do not: they delete selected text, or open a frame's title to be typed over. So
 * the events that lead to an edit are refused before any part of the editor sees them.
 */
import { InteractivityIdentifier } from '@blocksuite/affine/std/gfx'
import { BlockSelection, CursorSelection, SurfaceSelection, type BlockStdScope } from '@blocksuite/affine/std'
import { APP_BLOCK } from '@hundredfold/gateway-events'

/** What leads to an edit. Selecting, copying and scrolling do not pass this way, or are let through below. */
const EDITS = new Set(['keyDown', 'beforeInput', 'paste', 'cut', 'drop'])

/** Keys that change nothing: leaving a selection, holding the hand tool, and with Control or Command, select all, copy and zoom. */
const PLAIN_KEYS = new Set(['Escape', ' '])
const COMMAND_KEYS = new Set(['a', 'c', '0', '1', '+', '=', '-'])

const harmless = (event: Event): boolean =>
  event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey ? COMMAND_KEYS.has(event.key) : PLAIN_KEYS.has(event.key))

/** Enter on a selected app goes into it, which changes nothing. */
const entersApp = (std: BlockStdScope, event: Event): boolean => {
  if (!(event instanceof KeyboardEvent) || event.key !== 'Enter') return false
  // On a canvas, where the pointer is counts as a selection too.
  const [one, ...others] = std.selection.value.filter((each) => !each.is(CursorSelection))
  if (!one || others.length) return false
  const chosen = one.is(SurfaceSelection) ? one.elements : one.is(BlockSelection) ? [one.blockId] : []
  return chosen.length === 1 && std.store.getBlock(chosen[0]!)?.flavour === APP_BLOCK
}

export function holdStill(std: BlockStdScope, host: HTMLElement): void {
  const run = std.event.run
  std.event.run = (name, context, runners) => {
    const { event } = context.get('defaultState')
    if (EDITS.has(name) && !harmless(event) && !entersApp(std, event)) return
    run.call(std.event, name, context, runners)
  }
  // Dragging what is selected on a canvas moves it, and the canvas asks the note nothing before it does. A drag also
  // selects, so it is the moving itself that is refused.
  const canvas = std.getOptional(InteractivityIdentifier)
  if (canvas) Object.assign(canvas, { handleElementMove: () => {}, handleElementResize: () => {}, handleElementRotate: () => {} })
  // Some parts listen on the page for themselves: a frame's title for the second click, the file blocks for a drop.
  host.addEventListener('dblclick', (event) => event.stopPropagation(), { capture: true })
  host.addEventListener('drop', (event) => {
    // A chat or a tab of the dashboard's is no part of the note: it opens where it is let go.
    if (event.dataTransfer?.types.some((type) => type.startsWith('application/x-hundredfold-'))) return
    // Cancelled as well, or the browser would open the dropped file in the note's place.
    event.preventDefault()
    event.stopPropagation()
  }, { capture: true })
}
