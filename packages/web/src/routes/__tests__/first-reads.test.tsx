import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const calls = vi.hoisted(() => ({ getSessions: vi.fn(), getFeatures: vi.fn(), warm: vi.fn() }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getSessions: calls.getSessions, getFeatures: calls.getFeatures } }
})
vi.mock("@/hooks/use-calendar-warm", () => ({ warmCalendar: calls.warm }))

import { rememberSidebarSection, CALENDAR_SECTION, CHATS_SECTION } from "@/components/shell/shell-section"
import { useSessions } from "@/hooks/use-sessions"
import { queryKeys } from "@/lib/query-keys"
import { useCalendarEnabled } from "@/routes/todos/task-page/schedule/use-calendar-enabled"
import { FirstReadsBridge } from "../client-providers"

const switches: boolean[] = []
function Switch() {
  switches.push(useCalendarEnabled())
  return null
}
const titles: string[][] = []
function List() {
  const { data } = useSessions()
  if (data) titles.push(data.map((session) => String(session.title)))
  return null
}
const list = (title: string) => ({ sessions: [{ id: "a", title }], counts: {}, perGroup: 50 })
const app = (qc: QueryClient, children?: React.ReactNode) => <QueryClientProvider client={qc}><FirstReadsBridge />{children}</QueryClientProvider>
// The app's own defaults: nothing is read again on mount unless its query says so.
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000, refetchOnMount: false } } })

beforeEach(() => {
  vi.clearAllMocks()
  titles.length = 0
  localStorage.clear()
  window.history.replaceState(null, "", "/")
  calls.getSessions.mockImplementation(async () => list("First"))
  calls.getFeatures.mockResolvedValue({ calendarEnabled: true })
})

describe("what a page asks for before its workspace has loaded", () => {
  it("is the sessions list, which the workspace then does not ask for again", async () => {
    const qc = client()
    const { rerender } = render(app(qc))
    await waitFor(() => expect(qc.getQueryData(queryKeys.sessions.all)).toBeTruthy())
    rerender(app(qc, <List />))
    expect(titles.at(-1)).toEqual(["First"])
    expect(calls.getSessions).toHaveBeenCalledTimes(1)
  })

  it("is whether the calendar is on, which the first Todo opened then knows at once", async () => {
    const qc = client()
    const { rerender } = render(app(qc))
    await waitFor(() => expect(qc.getQueryData(["features", "calendar"])).toBe(true))
    switches.length = 0
    rerender(app(qc, <Switch />))
    expect(switches[0]).toBe(true)
    expect(calls.getFeatures).toHaveBeenCalledTimes(1)
  })

  it("a change told before the list is on screen is not lost: the list reads again as it mounts", async () => {
    const qc = client()
    const { rerender } = render(app(qc))
    await waitFor(() => expect(qc.getQueryData(queryKeys.sessions.all)).toBeTruthy())
    calls.getSessions.mockImplementation(async () => list("Renamed"))
    await act(() => qc.invalidateQueries({ queryKey: queryKeys.sessions.all }))
    rerender(app(qc, <List />))
    await waitFor(() => expect(titles.at(-1)).toEqual(["Renamed"]))
  })

  it.each([
    ["/calendar", CHATS_SECTION, 1],
    ["/todos", CALENDAR_SECTION, 1],
    ["/todos", CHATS_SECTION, 0],
    ["/", CALENDAR_SECTION, 0],
  ])("at %s with %s the last sidebar, the calendar is asked for %i times", (path, section, times) => {
    rememberSidebarSection(section)
    window.history.replaceState(null, "", path)
    render(app(client()))
    expect(calls.warm).toHaveBeenCalledTimes(times)
  })
})
