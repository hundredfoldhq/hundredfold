import { act, cleanup, render } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { findInNote } from "@/lib/find-in-note"
import { useAskedWords } from "../use-asked-words"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const doc = new Y.Doc()
for (const [id, words] of [["canvas-only", "a lantern"], ["line", "one lantern"]] as const) {
  const made = new Y.Map<unknown>([["sys:flavour", "affine:paragraph"]])
  made.set("prop:text", new Y.Text(words))
  doc.getMap("blocks").set(id, made)
}

/** A note's tab as the page draws it: the block on the canvas alone is not on the page. */
function Page({ drawn }: { drawn: boolean }) {
  useAskedWords("h1", doc, drawn)
  return <div data-note-tab="h1"><div className="human-note"><div data-block-id="line">one lantern</div></div></div>
}

describe("a note opened from a search", () => {
  it("scrolls to the first block the page draws with the words, once it has drawn the note", () => {
    vi.useFakeTimers()
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    findInNote("h1", "lantern")
    const page = render(<Page drawn={false} />)
    act(() => void vi.advanceTimersByTime(1000))
    expect(scrolled).not.toHaveBeenCalled()

    page.rerender(<Page drawn />)
    act(() => void vi.advanceTimersByTime(1000))
    const line = page.container.querySelector('[data-block-id="line"]')!
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(line.hasAttribute("data-note-found")).toBe(true)
    act(() => void vi.advanceTimersByTime(3000))
    expect(line.hasAttribute("data-note-found")).toBe(false)

    // Asked again while the note is open.
    act(() => findInNote("h1", "lantern"))
    act(() => void vi.advanceTimersByTime(1000))
    expect(scrolled).toHaveBeenCalledTimes(2)
  })
})
