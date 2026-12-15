import { act, renderHook } from "@testing-library/react"
import { flushSync } from "react-dom"
import { MemoryRouter, useLocation } from "react-router-dom"
import { useState, type ReactNode } from "react"
import { describe, expect, it } from "vitest"
import { useUsageView } from "../use-usage-view"

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={["/statistics?range=7d"]}>{children}</MemoryRouter>

describe("changing the view", () => {
  it("builds each change from the newest address, so two changes in one tick both land", () => {
    const { result } = renderHook(() => ({ view: useUsageView(), location: useLocation() }), { wrapper })
    act(() => {
      result.current.view.update((current) => ({ ...current, bucket: "week" }))
      result.current.view.update((current) => ({ ...current, filters: { ...current.filters, engine: ["codex"] } }))
    })
    const search = new URLSearchParams(result.current.location.search)
    expect(search.get("range")).toBe("7d")
    expect(search.get("bucket")).toBe("week")
    expect(search.getAll("engine")).toEqual(["codex"])
  })

  it("keeps the first change when the page renders for another reason before the router has drawn it", () => {
    const { result } = renderHook(() => ({ view: useUsageView(), location: useLocation(), redraw: useState(0)[1] }), { wrapper })
    act(() => {
      result.current.view.update((current) => ({ ...current, bucket: "week" }))
      flushSync(() => result.current.redraw(1))
      expect(result.current.location.search).not.toContain("bucket")
      result.current.view.update((current) => ({ ...current, filters: { ...current.filters, engine: ["codex"] } }))
    })
    const search = new URLSearchParams(result.current.location.search)
    expect(search.get("bucket")).toBe("week")
    expect(search.getAll("engine")).toEqual(["codex"])
  })
})
