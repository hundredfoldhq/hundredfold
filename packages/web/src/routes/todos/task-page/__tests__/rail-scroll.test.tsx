import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { PickerPopover } from "../../pickers/picker-shell"
import { RAIL_CLEARANCE, RailScroll } from "../rail-scroll"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Row() {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid="row">
      <button type="button" onClick={() => setOpen(true)}>Priority</button>
      {open && <PickerPopover label="Priority" testId="picker" onClose={() => setOpen(false)}><button type="button" data-picker-row>High</button></PickerPopover>}
    </div>
  )
}

describe("the Todo rail's own scroll area", () => {
  it("is as tall as the pane leaves it, and unbounded until the pane is measured", () => {
    const { rerender } = render(<RailScroll todoId="TSK-1" paneHeight={null}><p>rail</p></RailScroll>)
    const area = screen.getByTestId("task-rail-scroll")
    expect(area.style.maxHeight).toBe("")
    rerender(<RailScroll todoId="TSK-1" paneHeight={600}><p>rail</p></RailScroll>)
    expect(area.style.maxHeight).toBe(`${600 - RAIL_CLEARANCE}px`)
    expect(area.className).toContain("overflow-y-auto")
  })

  it("starts another Todo's rail from its top", () => {
    const { rerender } = render(<RailScroll todoId="TSK-1" paneHeight={600}><p>rail</p></RailScroll>)
    const area = screen.getByTestId("task-rail-scroll")
    area.scrollTop = 200
    rerender(<RailScroll todoId="TSK-1" paneHeight={500}><p>rail</p></RailScroll>)
    expect(area.scrollTop).toBe(200)
    rerender(<RailScroll todoId="TSK-2" paneHeight={500}><p>rail</p></RailScroll>)
    expect(area.scrollTop).toBe(0)
  })

  it("keeps a wheel to itself only while there is more in it than it shows", () => {
    let measure = () => {}
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { measure = callback }
      observe() {}
      disconnect() {}
    })
    render(<RailScroll todoId="TSK-1" paneHeight={600}><p>rail</p></RailScroll>)
    const area = screen.getByTestId("task-rail-scroll")
    const sized = (scrollHeight: number) => {
      Object.defineProperties(area, { scrollHeight: { value: scrollHeight, configurable: true }, clientHeight: { value: 520, configurable: true } })
      act(() => measure())
    }
    sized(900)
    expect(area.className).toContain("overscroll-contain")
    sized(520)
    expect(area.className).not.toContain("overscroll-contain")
  })

  it("carries a picker out of the area on a fixed box, still on its own row in the document", () => {
    render(<RailScroll todoId="TSK-1" paneHeight={600}><Row /></RailScroll>)
    fireEvent.click(screen.getByText("Priority"))
    const carrier = screen.getByTestId("popover-carrier")
    expect(carrier.parentElement).toBe(screen.getByTestId("row"))
    expect(carrier.contains(screen.getByTestId("picker"))).toBe(true)
    expect(carrier.className).toContain("fixed")
    // Still the picker it was: a press in it keeps it, one outside closes it.
    fireEvent.pointerDown(screen.getByText("High"))
    expect(screen.queryByTestId("picker")).not.toBeNull()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByTestId("picker")).toBeNull()
  })

  it("follows its row when the row moves with nothing scrolled or resized", async () => {
    render(<RailScroll todoId="TSK-1" paneHeight={600}><Row /></RailScroll>)
    fireEvent.click(screen.getByText("Priority"))
    const carrier = screen.getByTestId("popover-carrier")
    const row = screen.getByTestId("row")
    let left = 900
    row.getBoundingClientRect = () => new DOMRect(left, 120, 200, 34)
    carrier.getBoundingClientRect = () => new DOMRect(parseFloat(carrier.style.left) || 0, parseFloat(carrier.style.top) || 0, 0, 0)
    await waitFor(() => expect([carrier.style.left, carrier.style.top]).toEqual(["900px", "120px"]))
    // The sidebar folds away: the pane, and the row with it, slide over.
    left = 760
    await waitFor(() => expect(carrier.style.left).toBe("760px"))
  })

  it("leaves a picker outside the rail as it was", () => {
    render(<Row />)
    fireEvent.click(screen.getByText("Priority"))
    expect(screen.queryByTestId("popover-carrier")).toBeNull()
    expect(screen.getByTestId("picker").parentElement).toBe(screen.getByTestId("row"))
  })
})
