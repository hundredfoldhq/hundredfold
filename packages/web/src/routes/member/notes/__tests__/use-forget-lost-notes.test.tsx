import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { useForgetLostNotes } from "../use-forget-lost-notes"

/** Which tabs of a member's are forgotten as lost: those of a note they had, which the gateway no longer answers for. */

const listed = vi.hoisted(() => ({ notes: undefined as Array<{ id: string }> | undefined }))
const openNote = vi.hoisted(() => vi.fn())
const forgetSeen = vi.hoisted(() => vi.fn())
vi.mock("@/routes/notes/people", () => ({ useHumanNotes: () => ({ data: listed.notes }) }))
vi.mock("@/routes/notes/human/api", () => ({ openNote }))
vi.mock("@/routes/notes/human/marks", () => ({ forgetSeen }))

const tab = (id: string) => `note:people/${id}`
const layoutOf = (...ids: string[]) => ({
  root: ids.length ? { type: "group", id: "g1", tabs: ids.map(tab), activeTab: tab(ids[0]!) } : null,
})

const vanish = vi.fn()
function workspace(ids: string[], hydrated = true) {
  return { split: { layout: layoutOf(...ids) }, vanish, hydrated } as never
}

const gone = () => Promise.reject(new ApiError(404, "not there"))
const settled = () => new Promise((resolve) => setTimeout(resolve))

beforeEach(() => {
  listed.notes = undefined
  openNote.mockReset().mockImplementation(gone)
  vanish.mockReset()
  forgetSeen.mockReset()
})

describe("useForgetLostNotes", () => {
  it("forgets a tab kept from before whose note the list no longer holds and the gateway does not answer for", async () => {
    listed.notes = [{ id: "kept" }]
    renderHook(() => useForgetLostNotes(workspace(["kept", "lost"])))
    await settled()
    expect(vanish.mock.calls).toEqual([[tab("lost")]])
    expect(forgetSeen.mock.calls).toEqual([["lost"]])
    expect(openNote).toHaveBeenCalledTimes(1)
  })

  it("forgets a note that leaves the list while its tab is open, and nothing before the list has come", async () => {
    const view = renderHook(({ ids }) => useForgetLostNotes(workspace(ids)), { initialProps: { ids: [] as string[] } })
    view.rerender({ ids: ["shared"] })
    await settled()
    expect(openNote).not.toHaveBeenCalled()
    listed.notes = [{ id: "shared" }]
    view.rerender({ ids: ["shared"] })
    listed.notes = []
    view.rerender({ ids: ["shared"] })
    await settled()
    expect(vanish.mock.calls).toEqual([[tab("shared")]])
  })

  it("leaves an address they never had open, to say that it is not available", async () => {
    listed.notes = []
    const view = renderHook(({ ids }) => useForgetLostNotes(workspace(ids)), { initialProps: { ids: [] as string[] } })
    view.rerender({ ids: ["never"] })
    await settled()
    expect(openNote).not.toHaveBeenCalled()
    expect(vanish).not.toHaveBeenCalled()
  })

  it("keeps a tab the gateway still answers for, as a note made a moment ago, and one it cannot be asked about", async () => {
    listed.notes = []
    openNote.mockImplementationOnce(() => Promise.resolve({})).mockImplementationOnce(() => Promise.reject(new Error("offline")))
    renderHook(() => useForgetLostNotes(workspace(["new", "unreached"])))
    await settled()
    expect(openNote).toHaveBeenCalledTimes(2)
    expect(vanish).not.toHaveBeenCalled()
    expect(forgetSeen).not.toHaveBeenCalled()
  })

  it("waits for the tabs to be restored", async () => {
    listed.notes = []
    const view = renderHook(({ hydrated, ids }) => useForgetLostNotes(workspace(ids, hydrated)), { initialProps: { hydrated: false, ids: [] as string[] } })
    view.rerender({ hydrated: true, ids: ["lost"] })
    await settled()
    expect(vanish.mock.calls).toEqual([[tab("lost")]])
  })
})
