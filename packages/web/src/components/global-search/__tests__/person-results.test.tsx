import "@/test/preload-dialogs"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GlobalSearch } from "@/components/global-search"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
// The app's own client: what it holds on to is what is being tested.
import { queryClient } from "@/lib/query-client"
import { searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn(), heard: undefined as undefined | ((event: string, payload: unknown) => void) }))

vi.mock("@/lib/search-api", async (original) => ({ ...(await original<object>()), searchGlobal: mocks.searchGlobal }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connectionSeq: 0,
    subscribe: (next: (frame: { event: string; payload: unknown }) => void) => {
      mocks.heard = (event, payload) => next({ event, payload })
      return () => { mocks.heard = undefined }
    },
  }),
}))

const NOTE = searchResult({ kind: "note", id: "abc", title: "Harbour plan", url: "/notes/people/abc" })
const found = (results = [NOTE]) => searchResponse({ results })
const row = () => screen.queryByTestId("search-row-note:abc")
const type = (words: string) => fireEvent.change(searchField(), { target: { value: words } })

function Listening() {
  useQueryInvalidation()
  return null
}

const app = () => render(
  <QueryClientProvider client={queryClient}>
    <MemoryRouter>
      <Listening />
      <GlobalSearch initialOpen />
    </MemoryRouter>
  </QueryClientProvider>,
)

beforeEach(() => {
  localStorage.clear()
  queryClient.clear()
  mocks.searchGlobal.mockReset().mockResolvedValue(found())
})
afterEach(cleanup)

describe("a person's note in the palette", () => {
  it("is asked about again each time the same words are searched", async () => {
    app()
    type("harbour")
    await waitFor(() => expect(row()).toBeTruthy())

    mocks.searchGlobal.mockResolvedValue(found([]))
    type("other")
    await waitFor(() => expect(row()).toBeNull())
    type("harbour")

    await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalledTimes(3))
    expect(row()).toBeNull()
  })

  it("leaves a showing search as soon as it is lost", async () => {
    app()
    type("harbour")
    await waitFor(() => expect(row()).toBeTruthy())

    mocks.searchGlobal.mockReturnValue(new Promise(() => {}))
    act(() => mocks.heard!("human-notes:changed", { id: "abc", action: "gone" }))

    await waitFor(() => expect(row()).toBeNull())
    expect(document.body.textContent).not.toContain("Harbour plan")
  })

  it("is searched again when a note changes", async () => {
    mocks.searchGlobal.mockResolvedValue(found([]))
    app()
    type("harbour")
    await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalledTimes(1))

    mocks.searchGlobal.mockResolvedValue(found())
    act(() => mocks.heard!("human-notes:changed", { id: "abc", action: "updated" }))

    await waitFor(() => expect(row()).toBeTruthy())
  })
})
