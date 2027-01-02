import { act, cleanup, render } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { findInNote } from "@/lib/find-in-note"
import type { CanvasControls } from "@/lib/notes-editor/canvas"
import { useAskedWords } from "../use-asked-words"

const scrolled = vi.fn()
const shown = vi.fn()
const controls = { show: shown } as unknown as CanvasControls

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.scrollIntoView = scrolled
  // There is no layout here: a block has a place unless it is folded away.
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(function (this: Element) {
    return (this.closest("[data-folded]") ? [] : [{}]) as unknown as DOMRectList
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const doc = new Y.Doc()
function block(id: string, flavour: string, props: Record<string, unknown>, children: string[] = []): void {
  const made = new Y.Map<unknown>([["sys:flavour", flavour], ...Object.entries(props)])
  const held = new Y.Array<string>()
  held.push(children)
  made.set("sys:children", held)
  doc.getMap("blocks").set(id, made)
}
block("page", "affine:page", {}, ["note", "card"])
block("note", "affine:note", { "prop:displayMode": "both" }, ["line"])
block("line", "affine:paragraph", { "prop:text": new Y.Text("one lantern") })
block("card", "affine:note", { "prop:displayMode": "edgeless" }, ["far"])
block("far", "affine:paragraph", { "prop:text": new Y.Text("a lantern and a buoy") })

/** A note's tab: its page draws the page's line, and its canvas the card's too. */
function Tab({ drawn = true, startsOn = false }: { drawn?: boolean; startsOn?: boolean }) {
  const [canvas, showCanvas] = useState(startsOn)
  useAskedWords("h1", doc, drawn, { canvas, showCanvas, controls: canvas ? controls : undefined })
  return (
    <div data-note-tab="h1">
      <div className="human-note" data-as={canvas ? "canvas" : "page"}>
        <div data-block-id="line">one lantern</div>
        {canvas && <div data-block-id="far">a lantern and a buoy</div>}
      </div>
      <button onClick={() => showCanvas(!canvas)}>other</button>
    </div>
  )
}

const pass = (ms = 1000) => act(() => void vi.advanceTimersByTime(ms))
const drawnAs = (tab: ReturnType<typeof render>) => tab.container.querySelector("[data-as]")!.getAttribute("data-as")
const line = (tab: ReturnType<typeof render>, id: string) => tab.container.querySelector(`[data-block-id="${id}"]`)!

describe("a note opened from a search", () => {
  it("scrolls to the first block the page draws with the words, once it has drawn the note", () => {
    findInNote("h1", "lantern")
    const tab = render(<Tab drawn={false} />)
    pass()
    expect(scrolled).not.toHaveBeenCalled()

    tab.rerender(<Tab />)
    pass()
    expect(drawnAs(tab)).toBe("page")
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(line(tab, "line").hasAttribute("data-note-found")).toBe(true)
    pass(3000)
    expect(line(tab, "line").hasAttribute("data-note-found")).toBe(false)

    // Asked again while the note is open.
    act(() => findInNote("h1", "lantern"))
    pass()
    expect(scrolled).toHaveBeenCalledTimes(2)
    expect(shown).not.toHaveBeenCalled()
  })

  it("is shown as its canvas where only that has the words, and the canvas is moved to them", () => {
    findInNote("h1", "buoy")
    const tab = render(<Tab />)
    pass()
    expect(drawnAs(tab)).toBe("canvas")
    expect(shown).toHaveBeenCalledWith("far")
    expect(line(tab, "far").hasAttribute("data-note-found")).toBe(true)
    expect(scrolled).not.toHaveBeenCalled()

    // Gone to once: the person is left to look about, and to go back to the page.
    const times = shown.mock.calls.length
    act(() => tab.getByRole("button").click())
    act(() => tab.getByRole("button").click())
    pass()
    expect(shown).toHaveBeenCalledTimes(times)
  })

  it("goes back to its page for words that are there", () => {
    findInNote("h1", "lantern")
    const tab = render(<Tab startsOn />)
    pass()
    expect(drawnAs(tab)).toBe("page")
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(shown).not.toHaveBeenCalled()
  })

  it("passes over what is folded away, and where all of it is, points at what it is folded under", () => {
    function Folding({ both }: { both: boolean }) {
      useAskedWords("h1", doc, true, { canvas: false, showCanvas: () => {}, controls: undefined })
      return (
        <div data-note-tab="h1">
          <div className="human-note">
            <div data-block-id="above">a fold</div>
            <div data-folded><div data-block-id="line">one lantern</div></div>
            {both && <div data-block-id="again">another lantern</div>}
          </div>
        </div>
      )
    }
    block("again", "affine:paragraph", { "prop:text": new Y.Text("another lantern") })
    const note = doc.getMap<Y.Map<unknown>>("blocks").get("note")!.get("sys:children") as Y.Array<string>
    note.push(["again"])

    findInNote("h1", "lantern")
    const shownAgain = render(<Folding both />)
    pass()
    expect(line(shownAgain, "again").hasAttribute("data-note-found")).toBe(true)
    expect(line(shownAgain, "line").hasAttribute("data-note-found")).toBe(false)
    cleanup()

    note.delete(note.length - 1)
    findInNote("h1", "lantern")
    const folded = render(<Folding both={false} />)
    pass()
    expect(line(folded, "above").hasAttribute("data-note-found")).toBe(true)
    expect(line(folded, "line").hasAttribute("data-note-found")).toBe(false)
  })

  it("is left as it is where the words are in no block", () => {
    findInNote("h1", "harbour")
    const tab = render(<Tab startsOn />)
    pass()
    expect(drawnAs(tab)).toBe("canvas")
    expect(shown).not.toHaveBeenCalled()
  })
})
