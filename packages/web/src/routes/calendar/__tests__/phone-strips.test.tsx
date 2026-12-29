import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { dayModel } from "../model"
import { PhoneStrips } from "../grid/strips"
import { calendarFixture } from "./fixtures"

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), getSeries: async () => ({ owner: "@operator", series: [] }) }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))

const DAY = "2026-03-06"
const deadline = { todoId: "TSK-1", title: "Send it", dueAt: `${DAY}T00:00:00.000Z`, dateOnly: true, kind: "soft", state: null } as const

/* A phone's strips are drawn for a day with nothing on it too, which draws nothing; the same strips then get a day that has
 * something. Every hook is read before the early return, or React says it rendered more hooks than the time before. */
describe("a phone's strips", () => {
  it("go from a day with nothing to a day with a deadline without a change in the hooks they read", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const strips = (deadlines: Array<typeof deadline>) => {
      const data = calendarFixture({ deadlines })
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter><PhoneStrips day={dayModel(data, DAY, "UTC", DAY)} data={data} owner={undefined} columns="1fr" onOpen={() => {}} /></MemoryRouter>
        </QueryClientProvider>
      )
    }
    const warned = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      const { rerender } = render(strips([]))
      expect(screen.queryByTestId("strips")).toBeNull()
      rerender(strips([deadline]))
      expect(screen.getByTestId("strips")).toBeTruthy()
      // React says it in development: a hook read after an early return is read in a different order from one render to the next.
      expect(warned.mock.calls.map((call) => String(call[0])).filter((text) => /order of Hooks|more hooks/i.test(text))).toEqual([])
    } finally {
      warned.mockRestore()
    }
  })
})
