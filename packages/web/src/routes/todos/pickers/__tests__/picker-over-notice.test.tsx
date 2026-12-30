import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { PickerPopover } from "../picker-shell"

describe("a picker under the notice stack", () => {
  it("stays open for a press on a notice, and closes for one elsewhere", () => {
    const onClose = vi.fn()
    render(
      <>
        <div data-notices><button>Dismiss</button></div>
        <button>Elsewhere</button>
        <div><PickerPopover onClose={onClose} label="Labels"><span>rows</span></PickerPopover></div>
      </>,
    )

    fireEvent.pointerDown(screen.getByRole("button", { name: "Dismiss" }))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.pointerDown(screen.getByRole("button", { name: "Elsewhere" }))
    expect(onClose).toHaveBeenCalled()
  })
})
