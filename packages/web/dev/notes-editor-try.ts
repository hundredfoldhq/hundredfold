/**
 * The bar of the development page's `?try=1`, for trying the editor on a phone. It also says, after somebody has
 * been in another app, whether the phone kept the page: what was typed lives in the page alone until the gateway
 * stores notes, as words typed offline will afterwards (FR-032).
 */
import { startKeyboardInset } from '@/platform/viewport'

const LEFT_AT = 'notes-editor:left-at'

interface Editor {
  mount(mode: 'page' | 'canvas'): void
  undo(): void
  redo(): void
}

const minutes = (since: number) => {
  const seconds = Math.round((Date.now() - since) / 1000)
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
}

export function addTryBar(element: HTMLElement, editor: Editor): void {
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
  button('Undo', () => editor.undo())
  button('Redo', () => editor.redo())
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
}
