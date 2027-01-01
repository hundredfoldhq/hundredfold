// What is typed while no editor can take it: before the first one is drawn, and while one is replaced. A field holds
// the focus and the words, shows them, and hands them to the next editor at the place the person meant.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react"
import type { NoteEditor, NotePlace } from "@/lib/notes-editor"

interface Held {
  place: NotePlace
  /** How far the words were scrolled when the point was taken. */
  scrolled?: number
}

/** The place as it is now, with the editor scrolled to wherever the reader has got since. */
function now({ place, scrolled }: Held, body: Element | null | undefined): NotePlace {
  const view = body?.querySelector(".affine-page-viewport")
  return "x" in place && view ? { x: place.x, y: place.y - (view.scrollTop - (scrolled ?? view.scrollTop)) } : place
}

/** Types what the field holds where it was meant to go, and says what could not be. */
function handOver(area: HTMLTextAreaElement, held: Held, editor: NoteEditor | null, offer: (words: string) => void): void {
  const focused = document.activeElement === area
  // Ends a word still being composed, which is then in the field's value.
  if (focused) area.blur()
  const typed = area.value
  // The focus goes back to the note only if it was still here.
  const wanted = focused || !!typed
  const taken = !!editor && wanted && editor.typeAt(now(held, area.closest("[data-note-body]")), typed, focused)
  if (!taken && typed) offer(typed)
  // With nowhere in the note to go back to, the page's own holder keeps the focus from the app's shortcuts.
  if (!taken && focused) area.closest<HTMLElement>("[data-note-body]")?.focus({ preventScroll: true })
  area.value = ""
}

export interface Waiting {
  field: RefObject<HTMLTextAreaElement | null>
  /** The person means to type at `place`, and nothing can take it yet. */
  start(place: NotePlace, scrolled?: number): void
  /** True from then until the words have been handed over. */
  active: boolean
  words: string
  onWords(words: string): void
}

/**
 * `editor` is the one that is drawn and may be written with. `closed` is true where none is going to be. Words that
 * cannot be typed into the note go to `offer`, so does what is still held when the page goes.
 */
export function useWaiting(editor: NoteEditor | null, closed: boolean, offer: (words: string) => void): Waiting {
  const field = useRef<HTMLTextAreaElement>(null)
  const held = useRef<Held | null>(null)
  const [active, setActive] = useState(false)
  const [words, onWords] = useState("")
  const start = useCallback((place: NotePlace, scrolled?: number) => {
    held.current = { place, scrolled }
    setActive(true)
    field.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const area = field.current
    if (!held.current || !area || !(editor || closed)) return
    handOver(area, held.current, editor, offer)
    held.current = null
    onWords("")
    setActive(false)
  }, [editor, closed, offer])

  // What is held is in this field alone, so the page is not left without a word about it.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!field.current?.value) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [])

  const leaving = useRef(offer)
  leaving.current = offer
  useEffect(() => {
    const area = field.current
    return () => { if (area?.value) leaving.current(area.value) }
  }, [])

  return { field, start, active, words, onWords }
}

export function WaitingWords({ field, active, words, onWords }: Waiting) {
  return (
    <>
      <textarea
        ref={field}
        aria-label="Type while the note gets ready"
        tabIndex={-1}
        autoCapitalize="sentences"
        className="pointer-events-none absolute left-0 top-0 size-px resize-none overflow-hidden border-0 p-0 opacity-0"
        onChange={(event) => onWords(event.target.value)}
        // Tab would leave the words behind, and what follows it belongs with them.
        onKeyDown={(event) => { if (event.key === "Tab") event.preventDefault() }}
      />
      {active && words && (
        <p data-note-waiting role="status" className="absolute inset-x-3 bottom-3 z-10 m-0 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-[var(--fill-secondary)] p-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          Waiting to be added: {words}
        </p>
      )}
    </>
  )
}
