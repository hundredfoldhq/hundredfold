// A note opened from a search shows the first place the words are.
import { useEffect } from "react"
import type * as Y from "yjs"
import { blocksWith, onAsked, takeAsked } from "@/lib/find-in-note"
import { blockElement } from "./use-agent-changes"

/** How long the place is pointed at. */
const POINTED_MS = 2000
/** The editor draws a note's blocks before their words, so a place is gone to once it has stood still this many frames. */
const STILL = 10
/** And after this many it is gone to as it is, or not at all where the page draws none of the blocks. */
const FRAMES = 300

/** The first of these blocks that the page draws. One that is on the canvas alone is not among them. */
function firstDrawn(note: string, blocks: readonly string[]): HTMLElement | undefined {
  for (const block of blocks) {
    const element = blockElement(note, block)
    if (element) return element
  }
  return undefined
}

/** Scrolls to the block and points it out. Returns what gives that up. */
function show(note: string, blocks: readonly string[]): () => void {
  let frame = 0
  let looked = 0
  let still = 0
  let last = ""
  const look = () => {
    const element = firstDrawn(note, blocks)
    const box = element?.getBoundingClientRect()
    const now = box ? `${box.top} ${box.height}` : ""
    still = now && now === last ? still + 1 : 0
    last = now
    looked += 1
    if (still < STILL && looked < FRAMES) {
      frame = requestAnimationFrame(look)
    } else if (element) {
      element.scrollIntoView({ block: "center" })
      element.setAttribute("data-note-found", "")
      window.setTimeout(() => element.removeAttribute("data-note-found"), POINTED_MS)
    }
  }
  frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}

export function useAskedWords(note: string, doc: Y.Doc, drawn: boolean): void {
  useEffect(() => {
    if (!drawn) return
    let giveUp = () => {}
    const look = () => {
      const words = takeAsked(note)
      if (!words) return
      giveUp()
      giveUp = show(note, blocksWith(doc, words))
    }
    look()
    const stop = onAsked(look)
    return () => {
      stop()
      giveUp()
    }
  }, [note, doc, drawn])
}
