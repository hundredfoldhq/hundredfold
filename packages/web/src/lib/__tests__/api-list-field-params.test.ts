import { afterEach, describe, expect, it, vi } from "vitest"
import { api } from "../api"

/* The board's field and date filters reach the gateway as `is.<field>` / `not.<field>` (one param per value), `start`, `due`
 * and the zone that says where a day begins. */

function stubFetch() {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ workItems: [], total: 0 }), { status: 200, headers: { "content-type": "application/json" } }))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

function requested(fetchMock: ReturnType<typeof stubFetch>): URLSearchParams {
  const url = String(fetchMock.mock.calls[0][0])
  return new URL(url, "http://localhost").searchParams
}

afterEach(() => vi.unstubAllGlobals())

describe("api.listWorkItems field filters", () => {
  it("sends one is. param per value, keeping a comma inside a name", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", match: [{ field: "sprint", values: ["none", "Sprint, 2"] }] })
    expect(requested(fetchMock).getAll("is.sprint")).toEqual(["none", "Sprint, 2"])
  })

  it("sends not. for an is-not field, and fields side by side", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({
      status: "backlog",
      match: [{ field: "label", values: ["bug"], not: true }, { field: "humanAssignee", values: ["@operator", "user:u1"] }, { field: "priority", values: ["3"] }],
    })
    const sent = requested(fetchMock)
    expect(sent.getAll("not.label")).toEqual(["bug"])
    expect(sent.getAll("is.humanAssignee")).toEqual(["@operator", "user:u1"])
    expect(sent.getAll("is.priority")).toEqual(["3"])
    expect(sent.has("is.label")).toBe(false)
  })

  it("sends no param for an empty list or none at all", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", match: [{ field: "sprint", values: [] }] })
    expect([...requested(fetchMock).keys()].filter((key) => key.includes("."))).toEqual([])
  })

  it("no longer sends the single-value label, sprint or startable params", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog" })
    const sent = requested(fetchMock)
    for (const key of ["label", "sprint", "startable"]) expect(sent.has(key)).toBe(false)
  })
})

describe("api.listWorkItems date filters", () => {
  it("sends start and due with the zone it was given", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", start: "ready", due: "2026-12-20..2026-12-31", zone: "Europe/London" })
    const sent = requested(fetchMock)
    expect(sent.get("start")).toBe("ready")
    expect(sent.get("due")).toBe("2026-12-20..2026-12-31")
    expect(sent.get("zone")).toBe("Europe/London")
  })

  it("falls back to the browser's zone when a date is asked for without one", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", due: "overdue" })
    expect(requested(fetchMock).get("zone")).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
  })

  it("sends no zone, start or due when no date filter is set", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", zone: "Europe/London" })
    const sent = requested(fetchMock)
    for (const key of ["start", "due", "zone"]) expect(sent.has(key)).toBe(false)
  })
})
