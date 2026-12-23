import { fireEvent, render, screen } from "@testing-library/react"
import { useRef } from "react"
import { describe, expect, it } from "vitest"
import { EditorHost, isEditorOpen, useEditor } from "../editors/editor-host"

function TwoEditors() {
  const anchor = useRef<HTMLButtonElement>(null)
  const first = useEditor(anchor)
  const second = useEditor(anchor)
  const staleLeave = useRef<(() => void) | null>(null)
  return (
    <>
      <button ref={anchor} type="button">Anchor</button>
      <button type="button" onClick={() => first.open((close) => {
        staleLeave.current = close
        return <div role="dialog" aria-label="First editor">First</div>
      })}>Open first</button>
      <button type="button" onClick={() => second.open(() => <div role="dialog" aria-label="Second editor">Second</div>)}>Open second</button>
      <button type="button" onClick={() => staleLeave.current?.()}>Leave first</button>
    </>
  )
}

describe("the editor host", () => {
  it("ignores a stale editor's leave once another editor has replaced it", () => {
    render(<EditorHost><TwoEditors /></EditorHost>)
    fireEvent.click(screen.getByRole("button", { name: "Open first" }))
    expect(screen.getByRole("dialog", { name: "First editor" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Open second" }))
    expect(screen.queryByRole("dialog", { name: "First editor" })).toBeNull()
    expect(screen.getByRole("dialog", { name: "Second editor" })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Leave first" }))

    expect(screen.getByRole("dialog", { name: "Second editor" })).toBeTruthy()
    expect(isEditorOpen()).toBe(true)
  })
})
