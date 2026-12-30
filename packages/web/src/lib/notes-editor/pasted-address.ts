/**
 * A web address pasted on a canvas. The editor would make a link card of it, which a note does not have, and so
 * nothing at all would be pasted. It becomes a card holding the address as a link.
 */
import { EdgelessCRUDIdentifier } from '@blocksuite/affine/blocks/surface'
import { DEFAULT_NOTE_HEIGHT, DEFAULT_NOTE_WIDTH } from '@blocksuite/affine/model'
import { isUrlInClipboard, normalizeUrl } from '@blocksuite/affine/shared/utils'
import type { BlockStdScope } from '@blocksuite/affine/std'
import { GfxControllerIdentifier } from '@blocksuite/affine/std/gfx'
import { Text } from '@blocksuite/affine/store'

/** The address, when this paste is one the canvas would make a card of: not into text being edited, and no file. */
function addressFor(std: BlockStdScope, data: DataTransfer | null): string | undefined {
  const inField = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement
  if (inField || !data || data.files.length > 0 || std.get(GfxControllerIdentifier).selection.surfaceSelections[0]?.editing) return
  return isUrlInClipboard(data) ? data.getData('text/plain').trim() : undefined
}

function addCard(std: BlockStdScope, address: string): void {
  const gfx = std.get(GfxControllerIdentifier)
  const { x, y } = gfx.tool.lastMousePos$.peek()
  std.store.captureSync()
  const card = std.get(EdgelessCRUDIdentifier).addBlock('affine:note', { xywh: `[${x},${y},${DEFAULT_NOTE_WIDTH},${DEFAULT_NOTE_HEIGHT}]` }, std.store.root!.id)
  std.store.addBlock('affine:paragraph', { text: new Text([{ insert: address, attributes: { link: normalizeUrl(address) } }]) }, card)
  gfx.selection.set({ elements: [card], editing: false })
}

export function keepPastedAddresses(std: BlockStdScope): void {
  const run = std.event.run
  std.event.run = (name, context, runners) => {
    if (name === 'paste') {
      const event = context.get('clipboardState').raw
      const address = addressFor(std, event.clipboardData)
      if (address !== undefined) {
        event.preventDefault()
        addCard(std, address)
        return
      }
    }
    run.call(std.event, name, context, runners)
  }
}
