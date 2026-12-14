import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../hover-card"
import { LoadBoundary, LoadingScrim } from "../lazy-overlay"
import { DialogLoadBoundary } from "../dialog"
import { HoverPopover, HoverPopoverContent, HoverPopoverTrigger } from "../popover"

/* One primitive per role (research R4): the folded-in components keep their export names, and are the primitive's own
 * parts under them, so a caller that has not moved still gets the one implementation. */

describe("folded-in primitives", () => {
  it("a lazily loaded overlay stands in with the dialog's own loading scrim", () => {
    render(<LoadingScrim testId="sub-board-loading" />)
    const scrim = document.querySelector<HTMLElement>("[data-testid=sub-board-loading]")!
    expect(scrim.getAttribute("data-slot")).toBe("dialog-loading")
    expect(scrim.getAttribute("aria-hidden")).toBe("true")
    expect(scrim.className).toContain("pointer-events-none")
  })

  it("a lazily loaded overlay's load boundary is the dialog's", () => {
    expect(LoadBoundary).toBe(DialogLoadBoundary)
  })

  it("the hover card is the popover's hover and focus mode", () => {
    expect(HoverCard).toBe(HoverPopover)
    expect(HoverCardTrigger).toBe(HoverPopoverTrigger)
    expect(HoverCardContent).toBe(HoverPopoverContent)
  })
})
