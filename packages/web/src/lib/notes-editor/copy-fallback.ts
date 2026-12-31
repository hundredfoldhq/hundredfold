/**
 * Cut and Copy on a phone. The editor copies and cuts through `navigator.clipboard.write`, which Android's web view, and so the Android app,
 * refuses a page. There what the editor would have written is put on the clipboard the older way. Without this, Cut and
 * Copy did nothing at all.
 */
import type { BlockStdScope } from '@blocksuite/affine/std'
import { compressToEncodedURIComponent } from 'lz-string'

/**
 * What the editor was about to write, wrapped as its own write wraps it, or nothing where it could not be put back:
 * the snapshot in the HTML is what brings blocks, pictures and files back, so a picture without it is not put at all.
 */
function wrap(items: Record<string, unknown>): { text: string; html: string } | null {
  const { 'text/plain': plain, 'text/html': inner, 'image/png': image, ...blocks } = items
  const text = typeof plain === 'string' ? plain : ''
  const shown = typeof inner === 'string' ? inner : ''
  if (!shown && (text || image)) return text && !image ? { text, html: '' } : null
  const snapshot = compressToEncodedURIComponent(JSON.stringify(blocks))
  return { text, html: `<div data-blocksuite-snapshot='${snapshot}'>${shown}</div>` }
}

/**
 * Puts it on the clipboard the older way, or says that it cannot, and Cut then does not delete. Nothing here may
 * wait: WebKit copies only while the key press that asked is still being answered.
 */
function put(items: Record<string, unknown>): boolean {
  const wrapped = wrap(items)
  if (!wrapped) return false
  const { text, html } = wrapped
  let given = false
  const give = (event: ClipboardEvent) => {
    // Ahead of the editor's own handling of a copy, which would start all of this again.
    event.stopImmediatePropagation()
    event.preventDefault()
    if (text) event.clipboardData?.setData('text/plain', text)
    if (html) event.clipboardData?.setData('text/html', html)
    given = !!event.clipboardData
  }
  window.addEventListener('copy', give, { capture: true })
  try {
    return document.execCommand('copy') && given
  } finally {
    window.removeEventListener('copy', give, { capture: true })
  }
}

/**
 * Over plain http there is no `navigator.clipboard`, and the editor then handles no copy, cut or paste at all: a cut
 * took the words and a paste put nothing back. It is given the one call it looks for, which refuses, so that copying
 * goes the older way. Nothing else is added: the app asks for each other call by name.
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
    // Noted while the selection still stands, to be put by hand if the browser refuses the write.
    let made: Record<string, unknown> | undefined
    try {
      await write(async (items) => {
        const full = await update(items)
        made = { ...full }
        return full
      })
    } catch (refused) {
      if (!made || !put(made)) throw refused
    }
  }
  clipboard.writeToClipboard = async (update) => {
    const held = cut
    cut = null
    await writeOrPut(update)
    if (held) std.selection.set(held)
  }
}
