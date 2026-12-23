import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"

const getSeries = vi.hoisted(() => vi.fn())
vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), getSeries }))

import { useSeriesBoards } from "../series/use-series-boards"

it("offers the boards the gateway names for that calendar, as the app names a board", async () => {
  getSeries.mockResolvedValue({
    owner: "user:mia", series: [],
    boards: [{ slug: "book-club", displayName: null }, { slug: "ops", displayName: "Operations" }, { slug: "personal-2", displayName: null, personal: true }],
  })
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useSeriesBoards("user:mia"), { wrapper })
  expect(result.current).toEqual([])
  await waitFor(() => expect(result.current).toEqual([
    { value: "book-club", label: "Book Club" }, { value: "ops", label: "Operations" }, { value: "personal-2", label: "Personal", personal: true },
  ]))
  expect(getSeries).toHaveBeenCalledWith("user:mia")
})
