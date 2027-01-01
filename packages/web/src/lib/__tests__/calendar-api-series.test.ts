import { beforeEach, describe, expect, it, vi } from "vitest"
import { createSeries, type SeriesInput } from "../calendar-api"

const authFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authFetch: (...args: unknown[]) => authFetch(...args),
}))

const input: SeriesInput = {
  board: "home", template: { title: "Stretch" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", fixedTime: null, startsOn: "2026-01-05", endsOn: null,
}
const sent = () => authFetch.mock.calls[0]![0] as string

beforeEach(() => {
  authFetch.mockReset()
  authFetch.mockResolvedValue(new Response("{}", { status: 201 }))
})

describe("a new repeat", () => {
  it("always says what it was made from, so the gateway can tell it from a page that could not", async () => {
    await createSeries(undefined, input)
    expect(sent()).toBe("/api/calendar/series?copyOf=")
  })

  it("names the repeat it copies", async () => {
    await createSeries(undefined, input, "repeat/1")
    expect(sent()).toBe("/api/calendar/series?copyOf=repeat%2F1")
  })
})
