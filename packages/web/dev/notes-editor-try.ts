/**
 * The bar of the development page's `?try=1`, for trying the editor on a phone. It also says, after somebody has
 * been in another app, whether the phone kept the page: what was typed lives in the page alone until the gateway
 * stores notes, as words typed offline will afterwards (FR-032).
 */
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { NoteEditor } from '@/lib/notes-editor'
import { startKeyboardInset } from '@/platform/viewport'
import { NoteUndoRedo } from '@/routes/notes/undo-redo'

const LEFT_AT = 'notes-editor:left-at'

interface Editor {
  mount(mode: 'page' | 'canvas'): void
}

const minutes = (since: number) => {
  const seconds = Math.round((Date.now() - since) / 1000)
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
}

/** Adds the bar, and returns what gives its Undo and Redo the editor that is now mounted. */
export function addTryBar(element: HTMLElement, editor: Editor): (mounted: NoteEditor | null) => void {
  startKeyboardInset()
  const bar = document.createElement('div')
  bar.id = 'try'
  const said = document.createElement('output')
  const button = (label: string, press: () => void) => {
    const made = document.createElement('button')
    made.type = 'button'
    made.textContent = label
    // Pressing a button must not take the caret out of the note, or the keyboard would close.
    made.addEventListener('pointerdown', (event) => event.preventDefault())
    made.addEventListener('click', press)
    bar.append(made)
  }
  button('Page', () => editor.mount('page'))
  button('Canvas', () => editor.mount('canvas'))
  const history = document.createElement('div')
  const root = createRoot(history)
  bar.append(history)
  bar.append(said)
  element.before(bar)

  // A page the phone closes in the background is told nothing, so the time it was left stays behind. A reload
  // that somebody asks for is told, by `pagehide`, and clears it.
  const left = Number(localStorage.getItem(LEFT_AT))
  if (left) said.textContent = `The phone closed this page. Left ${minutes(left)} ago.`
  localStorage.removeItem(LEFT_AT)
  // A reload hides the page too, after `pagehide`.
  let going = false
  document.addEventListener('visibilitychange', () => {
    if (going) return
    if (document.visibilityState === 'hidden') return localStorage.setItem(LEFT_AT, String(Date.now()))
    const since = Number(localStorage.getItem(LEFT_AT))
    if (since) said.textContent = `Page kept after ${minutes(since)} away.`
    localStorage.removeItem(LEFT_AT)
  })
  addEventListener('pagehide', () => {
    going = true
    localStorage.removeItem(LEFT_AT)
  })
  addEventListener('pageshow', () => (going = false))
  return (mounted) => root.render(createElement(NoteUndoRedo, { editor: mounted }))
}
