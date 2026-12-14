import "@/test/preload-dialogs"
import { render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Sandbox" } }) }))
vi.mock("@/components/chat/file-open-context", () => ({ useOpenTodosTab: () => undefined }))
vi.mock("@/components/global-search/use-global-search", () => ({ useGlobalSearch: () => ({ data: undefined, error: null, isFetching: false, isPending: false }) }))
vi.mock("@/components/global-search/use-todo-workbench", () => ({ useTodoWorkbench: () => undefined }))

import { GlobalSearch } from "../global-search"

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GlobalSearch initialOpen />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("the search palette's result column", () => {
  it("is a named region the keyboard can reach, since it scrolls and its options take no focus of their own", async () => {
    open()
    const region = await screen.findByRole("region", { name: "Results" })
    expect(region.tabIndex).toBe(0)
    expect(region.className).toContain("overflow-y-auto")
    expect(within(region).getByText("Nothing opened from here yet")).toBeTruthy()
  })

  it("draws its focus ring inside itself, since the column sits flush with the dialog's clipped edges", async () => {
    open()
    // jsdom cannot paint it: the ring is the frame's inset shadow, shown while the column has keyboard focus, and the
    // column's own outline (the app-wide ring, 2px outside it) is switched off.
    const region = await screen.findByRole("region", { name: "Results" })
    expect(region.className.split(" ")).toContain("outline-none!")
    const frame = region.parentElement!
    expect(frame.hasAttribute("data-scroll-frame")).toBe(true)
    expect(frame.className).toContain("after:shadow-[inset_0_0_0_2px_var(--focus-ring)]")
    expect(frame.className).toContain("has-[>[data-scrollable]:focus-visible]:after:block")
    expect(region.hasAttribute("data-scrollable")).toBe(true)
  })
})
