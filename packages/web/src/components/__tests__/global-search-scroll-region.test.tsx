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
})
