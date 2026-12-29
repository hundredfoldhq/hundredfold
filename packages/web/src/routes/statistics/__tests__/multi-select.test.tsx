import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import { MultiSelect } from "../multi-select"

const OPTIONS = [{ value: "claude", label: "Own" }, { value: "claude:work", label: "Work" }, { value: "codex", label: "Codex" }]
const GROUPS = [{ id: "claude", label: "Claude", options: OPTIONS.slice(0, 2), allLabel: "All Claude accounts" }, { id: "codex", label: "Codex logins", options: OPTIONS.slice(2) }]

/** The filter with what is chosen kept apart from what is drawn, as it is while the address is on its way. */
function renderBehind(start: string[]) {
  let chosen = start
  render(<MultiSelect label="Account" loaded options={OPTIONS} groups={GROUPS} selected={start} onChange={(change) => { chosen = change(chosen) }} />)
  fireEvent.click(screen.getByRole("button", { name: /^Account: / }))
  return () => chosen
}

afterEach(cleanup)

describe("ticking before the last tick is drawn", () => {
  it("keeps both of two quick ticks", () => {
    const chosen = renderBehind([])
    fireEvent.click(screen.getByRole("checkbox", { name: "Work" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex" }))
    expect(chosen()).toEqual(["claude:work", "codex"])
  })

  it("adds a whole group to what was just ticked, and takes it back", () => {
    const chosen = renderBehind([])
    fireEvent.click(screen.getByRole("checkbox", { name: "Codex" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "All Claude accounts" }))
    expect(chosen()).toEqual(["codex", "claude", "claude:work"])
    fireEvent.click(screen.getByRole("checkbox", { name: "All Claude accounts" }))
    expect(chosen()).toEqual(["codex"])
  })
})
