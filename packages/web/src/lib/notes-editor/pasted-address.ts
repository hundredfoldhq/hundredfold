/**
 * A pasted address. One of the app's own notes, pasted into words or onto the canvas, is a link to that note. Any other
 * web address pasted on a canvas would be made a link card by the editor, which a note does not have, and so nothing at
 * all would be pasted: it becomes a card holding the address as a link.
 */
import { EdgelessCRUDIdentifier } from '@blocksuite/affine/blocks/surface'
import { DEFAULT_NOTE_HEIGHT, DEFAULT_NOTE_WIDTH } from '@blocksuite/affine/model'
import { isUrlInClipboard, normalizeUrl } from '@blocksuite/affine/shared/utils'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { Text } from '@blocksuite/affine/store'
import type { PastedLink } from '@/lib/note-link'
import { pastedNote, pasteNoteIntoText } from './note-links'

/** Whether what is pasted on the canvas goes to the canvas itself: not into text being edited, and not into a field. */
function onCanvas(std: BlockStdScope): boolean {
  const inField = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
  return !inField && !std.get(GfxControllerIdentifier).selection.surfaceSelections[0]?.editing
}

/** The link this paste is one the canvas would make a card of: a note's, or a web address, and no file. */
function linkFor(std: BlockStdScope, data: DataTransfer | null, note: PastedLink | undefined): PastedLink | undefined {
  if (!onCanvas(std)) return
  if (note) return note
  if (!data || data.files.length > 0 || !isUrlInClipboard(data)) return
  const address = data.getData('text/plain').trim()
  return { address: normalizeUrl(address), words: address }
}

function addCard(std: BlockStdScope, { address, words = ' ' }: PastedLink): void {
  const gfx = std.get(GfxControllerIdentifier)
  const { x, y } = gfx.tool.lastMousePos$.peek()
  std.store.captureSync()
  const card = std.get(EdgelessCRUDIdentifier).addBlock('affine:note', { xywh: `[${x},${y},${DEFAULT_NOTE_WIDTH},${DEFAULT_NOTE_HEIGHT}]` }, std.store.root!.id)
  std.store.addBlock('affine:paragraph', { text: new Text([{ insert: words, attributes: { link: address } }]) }, card)
  gfx.selection.set({ elements: [card], editing: false })
}

/** True once the paste has been answered here. */
function pasted(std: BlockStdScope, data: DataTransfer | null, canvas: boolean): boolean {
  if (std.store.readonly) return false
  const note = pastedNote(std, data)
  // On a canvas, what is not being typed into takes a card.
  const card = canvas ? linkFor(std, data, note) : undefined
  if (card) addCard(std, card)
  return card !== undefined || (note !== undefined && pasteNoteIntoText(std, note))
}

export function keepPastedAddresses(std: BlockStdScope, canvas: boolean): void {
  const run = std.event.run
  std.event.run = (name, context, runners) => {
    if (name === 'paste') {
      const event = context.get('clipboardState').raw
      if (pasted(std, event.clipboardData, canvas)) {
        event.preventDefault()
        return
      }
    }
    run.call(std.event, name, context, runners)
  }
}
