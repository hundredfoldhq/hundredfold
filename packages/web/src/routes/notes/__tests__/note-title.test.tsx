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

  it("keeps every key it answers from whoever listens further out", () => {
    const heard = vi.fn()
    document.addEventListener("keydown", heard)
    render(<NoteTitle value="Plan" onChange={() => {}} />)
    const title = screen.getByRole("textbox", { name: "Title" })
    fireEvent.keyDown(title, { key: "Enter" })
    fireEvent.keyDown(title, { key: "Enter", ctrlKey: true })
    fireEvent.keyDown(title, { key: "Enter", isComposing: true })
    fireEvent.keyDown(title, { key: "z", ctrlKey: true })
    fireEvent.keyDown(title, { key: "y", metaKey: true })
    expect(heard).not.toHaveBeenCalled()
    document.removeEventListener("keydown", heard)
  })
})
