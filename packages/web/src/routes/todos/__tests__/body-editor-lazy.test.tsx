import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { Editor } from "@tiptap/react"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { BodyEditor } from "../task-page/body-editor"

describe("the Todo body editor lazy boundary", () => {
  it("renders markdown first, then loads and focuses the editor before preserving its commit", async () => {
    const onCommit = vi.fn()
    const editorRef: { current: unknown | null } = { current: null }

    render(
      <BodyEditor
        body={"## Scope\n\nOriginal."}
        editable
        isDark
        onCommit={onCommit}
        editorRef={editorRef}
      />,
    )

    const readView = screen.getByTestId("task-body-read")
    expect(readView.querySelector("h2")?.textContent).toBe("Scope")
    expect(document.querySelector("[contenteditable=true]")).toBeNull()

    fireEvent.click(readView)

    // Crossing the lazy boundary means importing and transforming the whole
    // ProseMirror graph on demand, which does not fit waitFor's 1s default when
    // the rest of the suite is competing for the machine.
    const prose = await waitFor(
      () => {
        const element = document.querySelector<HTMLElement>(".ProseMirror[contenteditable=true]")
        if (!element || !editorRef.current) throw new Error("editor has not loaded")
        return element
      },
      { timeout: 4000 },
    )
    await waitFor(() => expect(document.activeElement).toBe(prose), { timeout: 4000 })

    ;(editorRef.current as { commands: { setContent: (content: string) => void } }).commands.setContent(
      "## Scope\n\nRewritten.",
    )
    fireEvent.blur(prose)

    await waitFor(() => expect(onCommit).toHaveBeenCalledTimes(1))
    expect(onCommit.mock.calls[0][0]).toContain("Rewritten.")
  }, 10000)

  it("tells a form of the text as it is typed, and is not set again by the form's own copy of it", async () => {
    const onDraft = vi.fn()
    const editorRef: { current: unknown | null } = { current: null }
    function Form() {
      const [body, setBody] = useState("Original.")
      return <BodyEditor body={body} editable isDark onCommit={() => {}} onDraft={(next) => { onDraft(next); setBody(next) }} editorRef={editorRef} />
    }
    render(<Form />)
    fireEvent.click(screen.getByTestId("task-body-read"))
    await waitFor(() => { if (!editorRef.current) throw new Error("editor has not loaded") }, { timeout: 4000 })
    const editor = editorRef.current as Editor
    const set = vi.spyOn(editor.commands, "setContent")
    act(() => { editor.commands.insertContentAt(editor.state.doc.content.size - 1, " And more.") })
    expect(onDraft).toHaveBeenCalledExactlyOnceWith("Original. And more.")
    expect(set).not.toHaveBeenCalled()
    expect(screen.getByTestId("task-body-editor").textContent).toBe("Original. And more.")
  }, 10000)

  it("goes back to what it was opened with on Escape, when it is edited as markdown", async () => {
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |"
    const onDraft = vi.fn()
    function Form() {
      const [body, setBody] = useState(table)
      return <BodyEditor body={body} editable isDark onCommit={() => {}} onDraft={(next) => { onDraft(next); setBody(next) }} />
    }
    render(<Form />)
    fireEvent.click(screen.getByTestId("task-body-read"))
    const field = await screen.findByTestId("task-body-raw-edit", {}, { timeout: 4000 })
    // Now a text the live editor could keep: the field stays the one being typed in.
    fireEvent.change(field, { target: { value: "Plain" } })
    expect(screen.getByTestId("task-body-raw-edit")).toBe(field)
    fireEvent.keyDown(field, { key: "Escape" })
    expect(onDraft.mock.calls.map(([text]) => text)).toEqual(["Plain", table])
  }, 10000)
})
