// The notes held open. A screen takes one and gives it back; one with anything unsaved is kept, still connected, until
// it is saved, and the page warns before it is left.
import { NoteSession } from "./session"

const held = new Map<string, { session: NoteSession; screens: number; stop: () => void }>()

const unsaved = (): boolean => [...held.values()].some(({ session }) => session.unsaved)

function leaving(event: BeforeUnloadEvent): void {
  // A word still being composed is in no note yet, so it is written before anything is counted.
  for (const { session } of held.values()) session.finish()
  if (!unsaved()) return
  event.preventDefault()
  event.returnValue = ""
}

function woken(): void {
  if (document.visibilityState === "hidden") return
  for (const { session } of held.values()) session.wake()
}

function listen(on: boolean): void {
  const how = on ? "addEventListener" : "removeEventListener"
  window[how]("beforeunload", leaving as EventListener)
  window[how]("online", woken)
  document[how]("visibilitychange", woken)
}

function drop(noteId: string): void {
  const one = held.get(noteId)
  if (!one || one.screens > 0) return
  one.session.rest()
  if (one.session.unsaved) return
  one.stop()
  one.session.close()
  held.delete(noteId)
  if (held.size === 0) listen(false)
}

/**
 * Calls `then` once no words typed into the note are held that are not in it: at once where none are. Answers what stops
 * the wait.
 */
export function onceNoWordsHeld(noteId: string, then: () => void): () => void {
  const session = held.get(noteId)?.session
  // A word still being composed is in no note yet, so it is written before anything is counted.
  session?.finish()
  if (!session?.wordsHeld) {
    then()
    return () => {}
  }
  let waiting = true
  const unsubscribe = session.subscribe(() => queueMicrotask(() => {
    // Looked at a turn later: a connection that ends says so before it hands back the words it still had.
    if (!waiting || session.wordsHeld) return
    stop()
    then()
  }))
  const stop = () => {
    waiting = false
    unsubscribe()
  }
  return stop
}

/** Returns what gives it back. */
export function holdNote(noteId: string, make: () => NoteSession = () => new NoteSession(noteId)): { session: NoteSession; release: () => void } {
  let one = held.get(noteId)
  if (!one) {
    if (held.size === 0) listen(true)
    const session = make()
    // Once nobody is looking, it goes as soon as it has nothing left to save.
    const stop = session.subscribe(() => queueMicrotask(() => drop(noteId)))
    held.set(noteId, (one = { session, screens: 0, stop }))
  } else if (one.screens === 0) {
    one.session.look()
  }
  one.screens++
  const { session } = one
  let given = false
  return {
    session,
    release() {
      if (given) return
      given = true
      held.get(noteId)!.screens--
      // Not at once: a screen redrawn in the same turn takes the same one again.
      setTimeout(() => drop(noteId))
    },
  }
}
