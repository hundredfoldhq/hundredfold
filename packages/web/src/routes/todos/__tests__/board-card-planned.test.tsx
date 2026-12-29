import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, renderHook, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { CardPlanned, NextBlocksProvider, useNextBlocks } from "../board/card-planned"

const getFeatures = vi.fn()
const getNextBlocks = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api")>()), api: { getFeatures: () => getFeatures() } }))
vi.mock("@/lib/todo-schedule-api", () => ({ getNextBlocks: (...args: unknown[]) => getNextBlocks(...args) }))

const next = { start: "2026-12-16T09:00:00.000Z", end: "2026-12-16T09:30:00.000Z", timeZone: "Europe/London", more: 0, fixed: false }

beforeEach(() => {
  vi.clearAllMocks()
  getFeatures.mockResolvedValue({ calendarEnabled: true })
})

describe("a board card's Planned line", () => {
  it("gives the next block in the calendar's zone, and how many follow", () => {
    render(<NextBlocksProvider value={{ "TSK-1": { ...next, timeZone: "America/New_York", more: 2 } }}><CardPlanned id="TSK-1" /></NextBlocksProvider>)
    const line = screen.getByTestId("board-planned-TSK-1")
    expect(line.textContent).toBe("Wed 16 Dec, 04:00 to 04:30+2")
    expect(line.getAttribute("title")).toBe("Planned Wed 16 Dec, 04:00 to 04:30, and 2 more")
  })

  it("says a fixed time is at it, and says nothing for a Todo with no block or no board to ask", () => {
    const { rerender } = render(<NextBlocksProvider value={{ "TSK-1": { ...next, fixed: true } }}><CardPlanned id="TSK-1" /></NextBlocksProvider>)
    expect(screen.getByTestId("board-planned-TSK-1").getAttribute("title")).toBe("At its fixed time Wed 16 Dec, 09:00 to 09:30")
    rerender(<NextBlocksProvider value={{}}><CardPlanned id="TSK-1" /></NextBlocksProvider>)
    expect(screen.queryByTestId("board-planned-TSK-1")).toBeNull()
    rerender(<CardPlanned id="TSK-1" />)
    expect(screen.queryByTestId("board-planned-TSK-1")).toBeNull()
  })
})

describe("the board's read of its cards' next blocks", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
  )

  it("is one read for all the cards, once the calendar is known to be on", async () => {
    getNextBlocks.mockResolvedValue({ "TSK-2": next })
    const { result } = renderHook(() => useNextBlocks(["TSK-2", "TSK-1", "TSK-2"]), { wrapper })
    await waitFor(() => expect(result.current).toEqual({ "TSK-2": next }))
    expect(getNextBlocks).toHaveBeenCalledTimes(1)
    expect(getNextBlocks).toHaveBeenCalledWith(["TSK-1", "TSK-2"])
  })

  it("asks nothing with the calendar off", async () => {
    getFeatures.mockResolvedValue({ calendarEnabled: false })
    const { result } = renderHook(() => useNextBlocks(["TSK-1"]), { wrapper })
    await waitFor(() => expect(getFeatures).toHaveBeenCalled())
    expect(result.current).toBeNull()
    expect(getNextBlocks).not.toHaveBeenCalled()
  })
})
