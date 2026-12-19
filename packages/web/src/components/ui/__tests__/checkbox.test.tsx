import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it } from "vitest"
import { Checkbox } from "../checkbox"

function Labelled({ start = false }: { start?: boolean }) {
  const [on, setOn] = useState(start)
  return (
    <label>
      <Checkbox checked={on} onChange={() => setOn(!on)} />
      Sprint 4
    </label>
  )
}

describe("Checkbox", () => {
  it("is a native checkbox the platform does not draw, named by its label", () => {
    render(<Labelled />)
    const box = screen.getByRole("checkbox", { name: "Sprint 4" }) as HTMLInputElement

    expect(box.type).toBe("checkbox")
    expect(box.className).toContain("appearance-none")
    expect(box.className).toContain("checked:bg-[var(--accent)]")
  })

  it("draws a mark that shows with the checked state, and hides it from assistive tech", () => {
    const { container } = render(<Labelled start />)
    const mark = container.querySelector("[data-slot=checkbox] svg")

    expect(mark?.getAttribute("aria-hidden")).toBe("true")
    expect(mark?.getAttribute("class")).toContain("peer-checked:opacity-100")
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true)
  })

  it("toggles from a click on its label and from Space, and keeps the shared focus ring", async () => {
    render(<Labelled />)
    const box = screen.getByRole("checkbox", { name: "Sprint 4" }) as HTMLInputElement

    await userEvent.click(screen.getByText("Sprint 4"))
    expect(box.checked).toBe(true)

    box.focus()
    await userEvent.keyboard(" ")
    expect(box.checked).toBe(false)
    expect(box.className).toContain("focus-outline")
  })

  it("keeps a checked box and its mark distinguishable in forced colors", () => {
    const { container } = render(<Labelled start />)
    const box = screen.getByRole("checkbox") as HTMLInputElement
    const mark = container.querySelector("[data-slot=checkbox] svg")

    expect(box.className).toContain("forced-colors:checked:bg-[Highlight]")
    expect(mark?.getAttribute("class")).toContain("forced-colors:text-[HighlightText]")
  })
})
