import { act, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PickerPopover } from "../picker-shell"

/* A picker whose content arrives, or grows, after it opened. jsdom lays nothing out, so the popover's natural height is given
 * here: drawn at 600 in a window 768 tall, less whatever it has been moved. */

let natural = 0
/** Tells the popover its content changed size: only of what it asked to be told about. */
let resized: () => void

function layout() {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: () => void) { resized = () => {} }
    observe(target: Element) { resized = () => { if (target.isConnected) this.callback() } }
    disconnect() { resized = () => {} }
  })
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => natural)
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const { style, dataset } = this as HTMLElement
    // Whatever holds it fills the window.
    if (dataset.testid !== "picker") return { top: 0, bottom: 768, right: 1024 } as DOMRect
    const top = 600 + Number.parseFloat(style.top) + 7
    const height = Math.min(natural, Number.parseFloat(style.maxHeight) || Infinity)
    return { top, bottom: top + height, height, left: 0, right: 314, width: 314 } as DOMRect
  })
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const grow = (height: number) => act(() => { natural = height; resized() })

describe("a picker popover near the bottom of the window", () => {
  it("moves up for content that outgrows it, and stays put when that content shrinks", () => {
    natural = 100
    layout()
    render(<PickerPopover label="Labels" testId="picker" onClose={() => {}}><p>rows</p></PickerPopover>)
    const drawn = () => { const { top, maxHeight } = screen.getByTestId("picker").style; return { top, maxHeight } }
    expect(drawn()).toEqual({ top: "-7px", maxHeight: "160px" })
    grow(300)
    expect(drawn()).toEqual({ top: "-147px", maxHeight: "300px" })
    grow(120)
    expect(drawn()).toEqual({ top: "-147px", maxHeight: "300px" })
    grow(400)
    expect(drawn()).toEqual({ top: "-247px", maxHeight: "400px" })
  })
})
