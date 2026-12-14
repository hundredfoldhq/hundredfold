import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { inkOnFill, SCHEMES } from "@/routes/__tests__/palette"
import { OptionPills } from "../option-pills"

const OPTIONS = [
  { value: "open", label: "Open" },
  { value: "scoped", label: "Scoped" },
]

describe("OptionPills", () => {
  it.each(SCHEMES)("reads the chosen pill's label at AA on its accent fill, %s", (scheme) => {
    render(<OptionPills label="Scope" options={OPTIONS} selected="scoped" onSelect={() => {}} />)
    const chosen = screen.getByRole("radio", { name: "Scoped", checked: true })
    expect(inkOnFill(chosen, scheme)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(SCHEMES)("reads an unchosen pill's label at AA on its fill, %s", (scheme) => {
    render(<OptionPills label="Scope" options={OPTIONS} selected="scoped" onSelect={() => {}} />)
    expect(inkOnFill(screen.getByRole("radio", { name: "Open", checked: false }), scheme)).toBeGreaterThanOrEqual(4.5)
  })
})
