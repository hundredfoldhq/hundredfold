import { act, renderHook } from "@testing-library/react"
import { MemoryRouter, useSearchParams } from "react-router-dom"
import { beforeEach, describe, expect, it } from "vitest"
import { BOARD_FILTERS_STORAGE_KEY, filtersToSearchParams } from "@/lib/todo-filters"
import { useBoardFilters } from "../board/use-board-filters"

/* The board's filter set must survive a return, a board switch and a new tab.
 * The URL still wins when it carries a filter; when it does not, the stored
 * set is the fallback — and a clear must stick rather than being undone by that
 * same fallback. This drives the real `useSearchParams` so the round trip is
 * the router's, not a stub of it. */

function renderFilters(initialEntry: string, enabled = true, persist = true) {
  return renderHook(
    () => {
      const [params, setParams] = useSearchParams()
      return { ...useBoardFilters(params, setParams, enabled, persist), search: params.toString() }
    },
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <MemoryRouter initialEntries={[initialEntry]}>{children}</MemoryRouter>
      ),
    },
  )
}

beforeEach(() => {
  localStorage.clear()
})

describe("useBoardFilters — URL and storage reconcile", () => {
  it("starts at the default on a genuinely empty board, storing nothing", () => {
    const { result } = renderFilters("/todos/b/home")
    expect(result.current.filters).toEqual({ status: "open" })
    expect(result.current.search).toBe("")
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
  })

  it("a URL that names a filter wins, and is remembered for next time", () => {
    const { result } = renderFilters("/todos/b/home?sprint=active&person=%40operator&agent=scout")
    expect(result.current.filters).toEqual({ status: "open", fields: { sprint: { values: ["active"] }, person: { values: ["@operator"] }, agent: { values: ["scout"] } } })
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("person=%40operator&agent=scout&sprint=active")
  })

  it("several sprints round-trip through the URL and storage, and a reload keeps them", () => {
    const first = renderFilters("/todos/b/home")
    act(() => first.result.current.setFilters({ status: "open", fields: { sprint: { values: ["none", "active"] } } }))
    expect(first.result.current.search).toBe("sprint=none&sprint=active")
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("sprint=none&sprint=active")
    first.unmount()
    // A fresh tab with nothing in the URL restores both; a shared link carries both.
    const tab = renderFilters("/todos/b/home")
    expect(tab.result.current.filters).toEqual({ status: "open", fields: { sprint: { values: ["none", "active"] } } })
    tab.unmount()
    localStorage.clear()
    const link = renderFilters("/todos/b/home?sprint=none&sprint=active")
    expect(link.result.current.filters).toEqual({ status: "open", fields: { sprint: { values: ["none", "active"] } } })
  })

  it("an old link with the single Assignee filter opens as the matching filter, and is remembered in the new form", () => {
    const me = renderFilters("/todos/b/home?assignee=%40operator")
    expect(me.result.current.filters).toEqual({ status: "open", fields: { agent: { values: ["@operator"] } } })
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("agent=%40operator")
    me.unmount()
    localStorage.clear()
    const agent = renderFilters("/todos/b/home?assignee=scout")
    expect(agent.result.current.filters).toEqual({ status: "open", fields: { agent: { values: ["scout"] } } })
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("agent=scout")
  })

  it("a view saved before the split comes back as the matching filter, and the URL is rewritten to the new params", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "status=executing&assignee=%40operator")
    const { result } = renderFilters("/todos/b/everything")
    expect(result.current.filters).toEqual({ status: "executing", fields: { agent: { values: ["@operator"] } } })
    expect(result.current.search).toBe("status=executing&agent=%40operator")
  })

  it("an empty URL falls back to the stored set and mirrors it back into the URL", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "sprint=active")
    const { result } = renderFilters("/todos/b/home")
    // A fresh mount (a new tab / a board switch that dropped the query) restores
    // the operator's view rather than resetting it.
    expect(result.current.filters).toEqual({ status: "open", fields: { sprint: { values: ["active"] } } })
    expect(result.current.search).toBe("sprint=active")
  })

  it("a set writes both the URL and storage, and a clear sticks", () => {
    const { result } = renderFilters("/todos/b/home")
    act(() => result.current.setFilters({ status: "open", fields: { sprint: { values: ["active"] } } }))
    expect(result.current.search).toBe("sprint=active")
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("sprint=active")

    // Clearing writes the cleared set first, so the fallback cannot resurrect it.
    act(() => result.current.setFilters({ status: "open" }))
    expect(result.current.filters).toEqual({ status: "open" })
    expect(result.current.search).toBe("")
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
  })

  it("carries the whole set, sprint included, through the round trip", () => {
    const stored = "status=executing&person=user%3Au1&agent=scout&department=platform&source=cron&date=week&label=infra&sprint=active&due=overdue"
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, stored)
    const { result } = renderFilters("/todos/b/everything")
    expect(result.current.filters).toEqual({
      status: "executing",
      fields: {
        person: { values: ["user:u1"] },
        agent: { values: ["scout"] },
        department: { values: ["platform"] },
        source: { values: ["cron"] },
        label: { values: ["infra"] },
        sprint: { values: ["active"] },
      },
      date: "week",
      due: "overdue",
    })
  })

  it("carries every new field, is-not and both dates across a reload, a new tab and a board switch, and Clear all stays cleared", () => {
    const set = {
      status: "open" as const,
      fields: {
        person: { values: ["@operator", "user:u1"], not: true },
        label: { values: ["bug", "@none"] },
        priority: { values: ["3"] },
        source: { values: ["cron"], not: true },
      },
      start: "ready",
      due: "2026-12-20..2026-12-31",
    }
    const first = renderFilters("/todos/b/home")
    act(() => first.result.current.setFilters(set))
    const written = localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)
    expect(written).toBe(filtersToSearchParams(set).toString())
    expect(first.result.current.search).toBe(written)
    first.unmount()
    // A new tab, then another board with nothing in its URL: both restore the same view.
    for (const path of ["/todos/b/home", "/todos/b/everything"]) {
      const tab = renderFilters(path)
      expect(tab.result.current.filters).toEqual(set)
      expect(tab.result.current.search).toBe(written)
      tab.unmount()
    }
    const cleared = renderFilters("/todos/b/home")
    act(() => cleared.result.current.setFilters({ status: "open" }))
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBeNull()
    cleared.unmount()
    const reload = renderFilters("/todos/b/home")
    expect(reload.result.current.filters).toEqual({ status: "open" })
  })

  it("opens a link or a stored copy from before the multi-value fields as the same view", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "label=bug&due=week")
    const { result } = renderFilters("/todos/b/home")
    expect(result.current.filters).toEqual({ status: "open", fields: { label: { values: ["bug"] } }, due: "week" })
    expect(result.current.search).toBe("label=bug&due=week")
  })

  it("never lets a stale stored value through that the gateway would refuse", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, `priority=9&start=soon&label=${"x".repeat(300)}&source=nope`)
    const { result } = renderFilters("/todos/b/home")
    expect(result.current.filters).toEqual({ status: "open" })
    expect(result.current.search).toBe("")
  })

  it("leaves a board without filters of its own alone (Attention)", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "sprint=active")
    const { result } = renderFilters("/todos/b/attention", false)
    // No fallback and no URL rewrite: the URL stays as it was.
    expect(result.current.filters).toEqual({ status: "open" })
    expect(result.current.search).toBe("")
    // And it does not overwrite the stored set either.
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("sprint=active")
  })
})

describe("useBoardFilters — a board that does not persist", () => {
  it("never reads the remembered set, and starts at the default", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "sprint=active&agent=scout")
    const { result } = renderFilters("/sub", true, false)
    expect(result.current.filters).toEqual({ status: "open" })
    expect(result.current.search).toBe("")
  })

  it("keeps its own filters in the location and leaves the remembered set as it was", () => {
    localStorage.setItem(BOARD_FILTERS_STORAGE_KEY, "agent=scout")
    const { result } = renderFilters("/sub?label=ops", true, false)
    expect(result.current.filters).toEqual({ status: "open", fields: { label: { values: ["ops"] } } })
    act(() => result.current.setFilters({ status: "open", fields: { person: { values: ["@operator"] } } }))
    expect(result.current.filters).toEqual({ status: "open", fields: { person: { values: ["@operator"] } } })
    expect(result.current.search).toBe("person=%40operator")
    expect(localStorage.getItem(BOARD_FILTERS_STORAGE_KEY)).toBe("agent=scout")
  })
})
