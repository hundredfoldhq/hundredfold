import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { NoteTitle } from "../human/title"

describe("a note's title", () => {
  it("goes to the words on Enter, but not on the Enter that finishes a composed word", () => {
    const done = vi.fn()
    render(<NoteTitle value="Plan" onChange={() => {}} onDone={done} />)
    const title = screen.getByRole("textbox", { name: "Title" })
    fireEvent.keyDown(title, { key: "Enter", isComposing: true })
    fireEvent.keyDown(title, { key: "Enter", keyCode: 229 })
    expect(done).not.toHaveBeenCalled()
    fireEvent.keyDown(title, { key: "Enter" })
    expect(done).toHaveBeenCalledOnce()
  })
})
