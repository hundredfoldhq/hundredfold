/**
 * Cut and Copy on a phone. The editor copies and cuts through `navigator.clipboard.write`, which Android's web view, and so the Android app,
 * refuses a page. There the text and its formatting are put on the clipboard the older way. Without this, Cut and
 * Copy did nothing at all.
 */
import type { BlockStdScope } from '@blocksuite/affine/std'

const FORMATS = ['text/plain', 'text/html'] as const

function put(items: Record<string, unknown>): boolean {
  const give = (event: ClipboardEvent) => {
    // Ahead of the editor's own handling of a copy, which would start all of this again.
    event.stopImmediatePropagation()
    event.preventDefault()
    for (const format of FORMATS) {
      const value = items[format]
      if (typeof value === 'string' && value) event.clipboardData?.setData(format, value)
    }
  }
  window.addEventListener('copy', give, { capture: true })
  try {
    return document.execCommand('copy')
  } finally {
    window.removeEventListener('copy', give, { capture: true })
  }
}

/**
 * Over plain http there is no `navigator.clipboard`, and the editor then handles no copy, cut or paste at all: a cut
 * took the words and a paste put nothing back. It is given the one call it looks for, which refuses, so that copying
 * goes the older way below. Nothing else is added: the app asks for each other call by name.
 */
export function clipboardOverHttp(): void {
  if (navigator.clipboard) return
  const write = () => Promise.reject(new DOMException('There is no clipboard over plain http.', 'NotAllowedError'))
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write } })
}

export function copyAndCut(std: BlockStdScope, host: HTMLElement): void {
  const { clipboard } = std
  const write = clipboard.writeToClipboard.bind(clipboard)
  // The editor deletes what was cut only once the clipboard has been written, and Android drops the selection as
  // soon as its own Cut is pressed. So what was selected is noted at the press, and selected again for the deletion.
  let cut: typeof std.selection.value | null = null
  host.addEventListener('cut', () => (cut = [...std.selection.value]), { capture: true })
  const writeOrPut: typeof write = async (update) => {
    // Made once, while the selection still stands: asked again after the refusal it would be of the whole block.
    let made: Record<string, unknown> = {}
    try {
      await write(async (items) => {
        const full = await update(items)
        made = { ...full }
        return full
      })
    } catch (refused) {
      if (!put(made)) throw refused
    }
  }
  clipboard.writeToClipboard = async (update) => {
    const held = cut
    cut = null
    await writeOrPut(update)
    if (held) std.selection.set(held)
  }
}
