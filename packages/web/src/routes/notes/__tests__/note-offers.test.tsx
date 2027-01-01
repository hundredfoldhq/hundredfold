import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { NoteOffers } from "../human/offers"

const copied = vi.hoisted(() => vi.fn(async () => ({ status: "performed" })))
vi.mock("@/platform", () => ({ copyText: copied }))

describe("the words offered above a note", () => {
  it("are shown without the spaces at their ends, and copied as typed", () => {
    render(<NoteOffers offers={[{ key: "1", words: " paint for the hall " }]} onDismiss={() => {}} />)
    expect(screen.getByRole("listitem").querySelector("span")!.textContent).toBe("paint for the hall")
    fireEvent.click(screen.getByRole("button", { name: "Copy" }))
    expect(copied).toHaveBeenCalledWith(" paint for the hall ")
  })

  it("leave out an offer of spaces alone, and say nothing where there is no other", () => {
    const blank = { key: "1", words: "   " }
    const { container, rerender } = render(<NoteOffers offers={[blank]} onDismiss={() => {}} />)
    expect(container.innerHTML).toBe("")
    rerender(<NoteOffers offers={[blank, { key: "2", words: "Pegs" }]} onDismiss={() => {}} />)
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
  })
})
