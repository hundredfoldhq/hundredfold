// What a search of people's notes keeps: the last answer from one search to the next, and nothing past that (FR-032).
import { createElement, type ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ searchHumanNotes: vi.fn() }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, searchHumanNotes: mocks.searchHumanNotes } }
})

import { ApiError } from "@/lib/api"
import { noteGone } from "@/lib/kept-answer"
import { HUMAN_SEARCH_KEY, useHumanNoteSearch } from "../people"

const answers: Record<string, string[]> = { marzipan: ["h1", "h2"], zebra: ["h3"] }
/** Words whose answer is not in yet. */
let held = new Set<string>()
let client: QueryClient

beforeEach(() => {
  held = new Set()
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mocks.searchHumanNotes.mockReset().mockImplementation((words: string) => (held.has(words)
    ? new Promise(() => {})
    : Promise.resolve({ notes: (answers[words] ?? []).map((id) => ({ id })) })))
})

afterEach(cleanup)

const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
const searching = () => renderHook(({ words }: { words: string }) => useHumanNoteSearch(words), { initialProps: { words: "marzipan" }, wrapper })
const ids = (hook: ReturnType<typeof searching>) => hook.result.current.data?.map((note) => note.id)
const cached = () => client.getQueryCache().findAll({ queryKey: HUMAN_SEARCH_KEY }).map((query) => query.queryKey.at(-1))

describe("a search of people's notes", () => {
  it("shows the last answer while the next words are looked for, without a note that has since gone", async () => {
    const hook = searching()
    await waitFor(() => expect(ids(hook)).toEqual(["h1", "h2"]))
    held.add("zebra")
    hook.rerender({ words: "zebra" })
    expect(ids(hook)).toEqual(["h1", "h2"])
    // No answer stays cached once it is no longer the one asked for.
    await waitFor(() => expect(cached()).toEqual(["zebra"]))

    act(() => noteGone("h1"))
    expect(ids(hook)).toEqual(["h2"])
  })

  it("keeps nothing past an emptied box", async () => {
    const hook = searching()
    await waitFor(() => expect(ids(hook)).toEqual(["h1", "h2"]))
    hook.rerender({ words: "" })
    expect(ids(hook)).toBeUndefined()
    await waitFor(() => expect(cached()).toEqual([""]))
    held.add("zebra")
    hook.rerender({ words: "zebra" })
    expect(ids(hook)).toBeUndefined()
  })

  it("finds nothing where there is no route to ask, and says when the asking failed", async () => {
    for (const status of [404, 403]) {
      mocks.searchHumanNotes.mockRejectedValueOnce(new ApiError(status, "no"))
      const hook = searching()
      await waitFor(() => expect(ids(hook)).toEqual([]))
      expect(hook.result.current.isError).toBe(false)
      hook.unmount()
    }
    client.clear()
    mocks.searchHumanNotes.mockRejectedValueOnce(new ApiError(500, "no"))
    const hook = searching()
    await waitFor(() => expect(hook.result.current.isError).toBe(true))
    expect(ids(hook)).toBeUndefined()
  })
})
