import { renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { useForgetLostNotes } from "../use-forget-lost-notes"

/** Which tabs of a member's are forgotten as lost: those of a note they had, which the gateway no longer answers for. */

const listed = vi.hoisted(() => ({ notes: undefined as Array<{ id: string }> | undefined }))
const openNote = vi.hoisted(() => vi.fn())
const listHumanNotes = vi.hoisted(() => vi.fn())
const forgetSeen = vi.hoisted(() => vi.fn())
const raiseNotice = vi.hoisted(() => vi.fn())
/** The words a note still holds, and what is called once it holds none. */
const words = vi.hoisted(() => new Map<string, () => void>())
const holding = vi.hoisted(() => new Set<string>())
vi.mock("@/lib/notices", () => ({ raiseNotice }))
vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listHumanNotes } }
})
vi.mock("@/routes/notes/human/sessions", () => ({
  onceNoWordsHeld: (id: string, then: () => void) => {
    if (holding.has(id)) words.set(id, then)
    else then()
    return () => void words.delete(id)
  },
}))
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
  listHumanNotes.mockReset().mockResolvedValue({ notes: [] })
  vanish.mockReset()
  forgetSeen.mockReset()
  raiseNotice.mockReset()
  words.clear()
  holding.clear()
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

  it("says a shared note is gone where it goes under their eyes, and not where they were away or it was their own", async () => {
    const leaves = async (before: Array<{ id: string; role?: string }> | undefined) => {
      raiseNotice.mockReset()
      listed.notes = before ?? []
      const view = renderHook(() => useForgetLostNotes(workspace(["one"])))
      listed.notes = []
      view.rerender()
      await settled()
      return raiseNotice.mock.calls.map(([notice]) => notice.title)
    }
    expect(await leaves([{ id: "one", role: "viewer" }])).toEqual(["This note is no longer shared with you."])
    expect(await leaves([{ id: "one", role: "owner" }])).toEqual([])
    expect(await leaves(undefined)).toEqual([])
    expect(vanish).toHaveBeenCalledTimes(3)
  })

  it("keeps the tab while words typed into the note are still held, and closes it once they are put away", async () => {
    holding.add("typed")
    listed.notes = [{ id: "typed" }]
    const view = renderHook(() => useForgetLostNotes(workspace(["typed"])))
    listed.notes = []
    view.rerender()
    await settled()
    expect(vanish).not.toHaveBeenCalled()
    words.get("typed")!()
    expect(vanish.mock.calls).toEqual([[tab("typed")]])
    // Its page had already said so.
    expect(raiseNotice).not.toHaveBeenCalled()
  })

  it("leaves a note that was given back while its words waited", async () => {
    holding.add("typed")
    listed.notes = [{ id: "typed" }]
    const view = renderHook(() => useForgetLostNotes(workspace(["typed"])))
    listed.notes = []
    view.rerender()
    await settled()
    listed.notes = [{ id: "typed" }]
    view.rerender()
    words.get("typed")!()
    expect(vanish).not.toHaveBeenCalled()
  })

  it("waits for the tabs to be restored", async () => {
    listed.notes = []
    const view = renderHook(({ hydrated, ids }) => useForgetLostNotes(workspace(ids, hydrated)), { initialProps: { hydrated: false, ids: [] as string[] } })
    view.rerender({ hydrated: true, ids: ["lost"] })
    await settled()
    expect(vanish.mock.calls).toEqual([[tab("lost")]])
  })

  it("asks again where the gateway could not say, and forgets once it says the note is not there", async () => {
    vi.useFakeTimers()
    try {
      listed.notes = []
      openNote.mockReset().mockRejectedValueOnce(new ApiError(502, "bad gateway")).mockRejectedValueOnce(new Error("offline")).mockImplementation(gone)
      renderHook(() => useForgetLostNotes(workspace(["lost"])))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(openNote).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(openNote).toHaveBeenCalledTimes(2)
      expect(vanish).not.toHaveBeenCalled()
      // The second wait is twice the first.
      await vi.advanceTimersByTimeAsync(4_000)
      expect(vanish.mock.calls).toEqual([[tab("lost")]])
    } finally {
      vi.useRealTimers()
    }
  })

  it("stops asking when the screen goes, and when the tab is closed by hand", async () => {
    vi.useFakeTimers()
    try {
      listed.notes = []
      openNote.mockReset().mockRejectedValue(new Error("offline"))
      const screen = renderHook(() => useForgetLostNotes(workspace(["lost"])))
      await vi.advanceTimersByTimeAsync(10)
      screen.unmount()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(openNote).toHaveBeenCalledTimes(1)
      const view = renderHook(({ ids }) => useForgetLostNotes(workspace(ids)), { initialProps: { ids: ["lost"] } })
      await vi.advanceTimersByTimeAsync(10)
      view.rerender({ ids: [] })
      await vi.advanceTimersByTimeAsync(600_000)
      expect(openNote).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("loses nothing where Notes is switched off, which answers for the list as for every note", async () => {
    listed.notes = []
    listHumanNotes.mockRejectedValue(new ApiError(404, "not there"))
    renderHook(() => useForgetLostNotes(workspace(["own", "shared"])))
    await settled()
    expect(openNote).toHaveBeenCalledTimes(2)
    expect(vanish).not.toHaveBeenCalled()
    expect(forgetSeen).not.toHaveBeenCalled()
    expect(raiseNotice).not.toHaveBeenCalled()
  })

  it("keeps nothing of a note whose tab is closed by hand while its words wait, and forgets it when it is lost again", async () => {
    holding.add("typed")
    listed.notes = [{ id: "typed" }]
    const view = renderHook(({ ids }) => useForgetLostNotes(workspace(ids)), { initialProps: { ids: ["typed"] } })
    listed.notes = []
    view.rerender({ ids: ["typed"] })
    await settled()
    view.rerender({ ids: [] })
    expect(forgetSeen.mock.calls).toEqual([["typed"]])
    expect(words.has("typed")).toBe(false)

    holding.clear()
    listed.notes = [{ id: "typed" }]
    view.rerender({ ids: ["typed"] })
    listed.notes = []
    view.rerender({ ids: ["typed"] })
    await settled()
    expect(forgetSeen.mock.calls).toEqual([["typed"], ["typed"]])
    expect(raiseNotice).toHaveBeenCalledTimes(1)
  })
})
