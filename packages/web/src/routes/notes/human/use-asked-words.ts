// A note opened from a search shows the first place the words are.
import { useEffect } from "react"
import type * as Y from "yjs"
import { blocksWith, onAsked, takeAsked } from "@/lib/find-in-note"
import { blockElement } from "./use-agent-changes"

/** How long the place is pointed at. */
const POINTED_MS = 2000

/** Scrolls to the first of these blocks that the page draws, and points it out. */
function show(note: string, blocks: readonly string[]): void {
  for (const block of blocks) {
    const element = blockElement(note, block)
    if (!element) continue
    element.scrollIntoView({ block: "center" })
    element.setAttribute("data-note-found", "")
    window.setTimeout(() => element.removeAttribute("data-note-found"), POINTED_MS)
    return
  }
}

export function useAskedWords(note: string, doc: Y.Doc, drawn: boolean): void {
  useEffect(() => {
    if (!drawn) return
    let frame = 0
    const look = () => {
      const words = takeAsked(note)
      // A frame later: the page has by then put the reader back where they were, which this goes over.
      if (words) frame = requestAnimationFrame(() => show(note, blocksWith(doc, words)))
    }
    look()
    const stop = onAsked(look)
    return () => {
      stop()
      cancelAnimationFrame(frame)
    }
  }, [note, doc, drawn])
}
