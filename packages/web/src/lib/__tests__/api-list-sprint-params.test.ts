import { afterEach, describe, expect, it, vi } from "vitest"
import { api } from "../api"

/* The board's `sprint` filter reaches the gateway as one `sprint` param per entry. */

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

describe("api.listWorkItems sprint filter", () => {
  it("sends the single-value form as one param", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", sprint: "active" })
    expect(requested(fetchMock).getAll("sprint")).toEqual(["active"])
  })

  it("repeats the param for a list, keeping a comma inside a name", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", sprint: ["none", "Sprint, 2"] })
    expect(requested(fetchMock).getAll("sprint")).toEqual(["none", "Sprint, 2"])
  })

  it("sends no param for an empty list or none at all", async () => {
    const fetchMock = stubFetch()
    await api.listWorkItems({ status: "backlog", sprint: [] })
    expect(requested(fetchMock).has("sprint")).toBe(false)
  })
})
