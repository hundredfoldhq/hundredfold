// A note opened from a search shows the first place the words are: on its page, or on its canvas where only that has them.
// One opened by a link to a block shows that block, or its top where the block has gone.
import { useEffect, useState } from "react"
import type * as Y from "yjs"
import { onAsked, placeOfBlock, placesWith, takeAsked } from "@/lib/find-in-note"
import { noteLinkAt } from "@/lib/note-link"
import type { CanvasControls } from "@/lib/notes-editor/canvas"
import { blockElement } from "./use-agent-changes"

/** How long the place is pointed at. */
const POINTED_MS = 2000
/** The editor draws a note's blocks before their words, so a place is gone to once it has stood still this many frames. */
const STILL = 10
/** And after this many it is gone to as it is, or not at all where none of the blocks is drawn. */
const FRAMES = 300

/** Calls `then` once what `find` finds has stood still. Returns what gives that up. */
function whenStill(find: () => HTMLElement | null, then: (element: HTMLElement | null) => void): () => void {
  let frame = 0
  let looked = 0
  let still = 0
  let last = ""
  const look = () => {
    const element = find()
    const box = element?.getBoundingClientRect()
    const now = box ? `${box.top} ${box.left} ${box.height}` : ""
    still = now && now === last ? still + 1 : 0
    last = now
    looked += 1
    if (still < STILL && looked < FRAMES) frame = requestAnimationFrame(look)
    else then(element)
  }
  frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}

/** Whether the editor gives it a place: what is folded away has none. */
const boxed = (element: Element): boolean => element.getClientRects().length > 0

/** The nearest block above it that has a place, which is what it is folded under. */
function boxedAbove(note: string, element: Element): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(`[data-note-tab="${CSS.escape(note)}"] .human-note [data-block-id]`)]
  return all.slice(0, all.indexOf(element as HTMLElement)).reverse().find(boxed) ?? null
}

/** The first of these blocks that has a place or, where each is folded away, the block above the first. */
function shownBlock(note: string, blocks: readonly string[]): HTMLElement | null {
  let above: HTMLElement | null = null
  for (const block of blocks) {
    const element = blockElement(note, block)
    if (!element) continue
    if (boxed(element)) return element
    above ??= boxedAbove(note, element)
  }
  return above
}

function point(element: HTMLElement): void {
  element.setAttribute("data-note-found", "")
  window.setTimeout(() => element.removeAttribute("data-note-found"), POINTED_MS)
}

/** Scrolls to the first of these blocks that the page shows, and points it out. */
function goOnPage(note: string, blocks: readonly string[], done: () => void): () => void {
  return whenStill(() => shownBlock(note, blocks), (element) => {
    element?.scrollIntoView({ block: "center" })
    if (element) point(element)
    done()
  })
}

/** Moves the canvas to a thing, and points it out where it is drawn as one: a shape is not. */
function goOnCanvas(note: string, thing: string, canvas: CanvasControls, done: () => void): () => void {
  let frame = 0
  let waited = 0
  let stop = () => {}
  const go = () => {
    // A canvas looks at its first card once it stands, which is not to come after this.
    if (++waited < STILL) {
      frame = requestAnimationFrame(go)
      return
    }
    canvas.show(thing)
    // A line is drawn once the view is at its card, and the view is then put on the line itself.
    stop = whenStill(() => shownBlock(note, [thing]), (element) => {
      if (element) {
        canvas.show(element.getAttribute("data-block-id")!)
        point(element)
      }
      done()
    })
  }
  frame = requestAnimationFrame(go)
  return () => {
    cancelAnimationFrame(frame)
    stop()
  }
}

/** The two ways a note is shown, as its page has them. */
export interface Shown {
  canvas: boolean
  showCanvas(canvas: boolean): void
  /** The canvas's, once there is an editor of one. */
  controls: CanvasControls | undefined
}

/** The block the window's own address names in this note, taken out of it so that it is gone to once. */
function fromAddress(note: string): { block: string } | undefined {
  const { pathname, search, hash } = window.location
  const target = noteLinkAt(pathname + hash)
  if (target?.id !== note || !target.block) return undefined
  window.history.replaceState(window.history.state, "", pathname + search)
  return { block: target.block }
}

export function useAskedWords(note: string, doc: Y.Doc, drawn: boolean, { canvas, showCanvas, controls }: Shown): void {
  const [sought, setSought] = useState<{ places: string[]; canvas: boolean }>()
  useEffect(() => {
    if (!drawn) return
    const look = () => {
      const asked = takeAsked(note) ?? fromAddress(note)
      if (!asked) return
      const places = "block" in asked ? placeOfBlock(doc, asked.block) : placesWith(doc, asked.words)
      const onCanvas = !places.page.length
      const there = onCanvas ? places.canvas : places.page
      if (!there.length) return
      showCanvas(onCanvas)
      setSought({ places: there, canvas: onCanvas })
    }
    look()
    return onAsked(look)
  }, [note, doc, drawn, showCanvas])

  useEffect(() => {
    if (!sought) return
    const done = () => setSought(undefined)
    // Shown the other way since, by the person, who is then left where they are.
    if (sought.canvas !== canvas) return done()
    if (!sought.canvas) return goOnPage(note, sought.places, done)
    if (controls) return goOnCanvas(note, sought.places[0]!, controls, done)
  }, [sought, canvas, controls, note])
}
