import "@/test/preload-dialogs"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import { TodoFilterSheet } from "../todo-filter-sheet"

/* The phone's filter sheet is the dialog's bottom sheet (research R3): docked, with the dialog's one handle. */

vi.mock("../person-filter", () => ({
  usePersonFilterChoices: () => ({ me: "@operator", people: [], offerOperator: false, meLabel: "Me" }),
  personFilterLabel: () => undefined,
}))

function renderSheet(onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <TodoFilterSheet filters={{ status: "open" }} onChange={vi.fn()} employees={[]} departments={[]} byName={new Map()} onClose={onClose} />
    </QueryClientProvider>,
  )
  return onClose
}

describe("TodoFilterSheet", () => {
  it("is the dialog's bottom sheet, with the dialog's one handle", async () => {
    renderSheet()
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    expect(sheet.getAttribute("data-testid")).toBe("todo-filter-sheet")
    expect(sheet.getAttribute("data-slot")).toBe("dialog-content")
    expect(sheet.getAttribute("data-placement")).toBe("sheet-bottom")
    expect(sheet.querySelectorAll("[aria-hidden=true].rounded-full")).toHaveLength(1)
    expect(sheet.querySelector("[data-slot=dialog-grabber]")).not.toBeNull()
  })

  it("tells the board to drop it once its exit is over, from the close button or Escape", async () => {
    const onClose = renderSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    await userEvent.click(screen.getByRole("button", { name: "Close filters" }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole("dialog")).toBeNull()

    const onEscape = renderSheet()
    await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(onEscape).toHaveBeenCalledTimes(1))
  })
})
