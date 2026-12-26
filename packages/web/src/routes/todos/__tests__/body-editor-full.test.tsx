import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { BodyEditor } from "../task-page/body-editor"

const LONG_BODY = "## Scope\n\n" + Array.from({ length: 80 }, (_, i) => `- item ${i}`).join("\n")

/* jsdom lays nothing out, so a tall body is faked through the one measurement a clamp would read. */
Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 4000 })

afterEach(() => vi.restoreAllMocks())

function renderBody(editable = true) {
  return render(<BodyEditor body={LONG_BODY} editable={editable} isDark onCommit={vi.fn()} />)
}

describe("a long Todo description", () => {
  it.each([true, false])("is shown in full, with nothing to expand (editable: %s)", (editable) => {
    const { container } = renderBody(editable)

    expect(screen.getByText("item 79")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /show more|show less/i })).toBeNull()
    expect([...container.querySelectorAll<HTMLElement>("*")].filter((node) => node.style.maxHeight || node.style.maskImage)).toEqual([])
  })

  it("opens the editor when its text is clicked", async () => {
    renderBody()

    fireEvent.click(screen.getByTestId("task-body-read").querySelector("h3")!)

    await waitFor(() => expect(document.querySelector(".ProseMirror[contenteditable=true]")).toBeTruthy(), {
      timeout: 4000,
    })
  }, 10000)
})
