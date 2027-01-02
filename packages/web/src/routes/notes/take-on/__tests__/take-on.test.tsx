import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { JobOrHook } from "../api"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  authFetch: vi.fn(),
  listHumanNotes: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
}))

vi.mock("@/lib/api", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/api")>(), get: mocks.get, api: { ...(await importOriginal<typeof import("@/lib/api")>()).api, listHumanNotes: mocks.listHumanNotes } }))
vi.mock("@/lib/auth", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/auth")>(), authFetch: mocks.authFetch }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))

import { ApiError } from "@/lib/api"
import { takeOnAt, takeOnHref } from "../address"
import { KeptOutLine } from "../kept-out-line"
import { KeptOutMenu, KeptOutRow } from "../kept-out-row"
import { TakeOnPage } from "../take-on-page"

const job = (ref: string, more: Partial<JobOrHook> = {}): JobOrHook => ({
  kind: "cron", ref, name: `Job ${ref}`, prompt: `Prompt of ${ref}\nsecond line`, fingerprint: `print-${ref}`,
  stops: true, unrecorded: true, writers: [], ...more,
})
const hook = job("told", { kind: "board_hook", name: "told", writers: ["Ana", "Sam"], unrecorded: false })

let items: JobOrHook[] = []
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  localStorage.clear()
  mocks.member = null
  items = [job("a"), hook]
  mocks.get.mockReset().mockImplementation(async () => ({ items }))
  mocks.authFetch.mockReset()
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: [{ id: "n1", role: "owner" }] })
  const now = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => now() + skipped)
})
afterEach(() => {
  cleanup()
  vi.mocked(Date.now).mockRestore()
})

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

/** With the app's own defaults: what it has read is kept five minutes and not read again by a screen that opens. */
const appClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 5 * 60_000, refetchOnMount: false } } })

function draw(children: React.ReactNode, client = appClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}<Where /></MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

const entry = (ref: string) => document.querySelector<HTMLElement>(`[data-take-on$="/${ref}"]`)!
const order = () => [...document.querySelectorAll<HTMLElement>("[data-take-on]")].map((one) => one.dataset.takeOn)
const button = (ref: string) => within(entry(ref)).getByRole<HTMLButtonElement>("button", { name: "Let its agents use my notes" })
const read = (ref: string) => within(entry(ref)).getByRole<HTMLInputElement>("checkbox", { name: "I’ve read the new version" })

/** Time passes, so that the words on the page have settled. */
let skipped = 0
const settle = () => { skipped += 1000 }
/** Long enough for a press that was counted to have sent its request. */
const sending = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 20) }))
const sent = () => mocks.authFetch.mock.calls.map(([url, init]) => [url, init.body])

describe("the list", () => {
  it("shows each whole prompt with its own button, and who wrote it only where somebody else did", async () => {
    items = [job("a"), hook, job("open", { stops: false })]
    draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    expect(entry("a").querySelector("pre")!.textContent).toBe("Prompt of a\nsecond line")
    expect(within(entry("a")).queryByText(/wrote its prompt|Nobody is recorded/)).toBeNull()
    expect(within(entry("told")).getByText("Ana and Sam wrote its prompt.")).toBeTruthy()
    // One that keeps nobody out is not listed.
    expect(screen.queryByText("Job open")).toBeNull()
    expect(screen.getAllByRole("button", { name: "Let its agents use my notes" })).toHaveLength(2)
  })

  it("takes one on for the text shown, and leaves it in its place, saying so, until the page is left", async () => {
    items = [job("a"), job("b"), hook]
    mocks.authFetch.mockImplementation(async () => { items = [job("b"), hook]; return answer(200, { taken: true }) })
    const first = draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    settle()
    fireEvent.click(button("a"))
    await waitFor(() => expect(within(entry("a")).getByRole("status").textContent).toBe("You let its agents use your notes."))
    expect(sent()).toEqual([["/api/instruction-authors/cron/a/own", JSON.stringify({ fingerprint: "print-a" })]])
    // Nothing has moved up to where the button was: a second press there reaches no other entry.
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(order()).toEqual(["cron/a", "cron/b", "board_hook/told"])
    expect(within(entry("a")).queryByRole("button")).toBeNull()
    first.unmount()

    draw(<TakeOnPage open={null} />, first.client)
    await screen.findByText("Job b")
    await waitFor(() => expect(order()).toEqual(["cron/b", "board_hook/told"]))
  })

  it("counts no press on words that have only just arrived", async () => {
    draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    fireEvent.click(button("a"))
    await sending()
    expect(mocks.authFetch).not.toHaveBeenCalled()
  })

  it("shows nothing it held from before it opened", async () => {
    const client = appClient()
    client.setQueryData(["instruction-authors"], [job("a", { prompt: "An old prompt", fingerprint: "print-0" })])
    let arrive!: () => void
    mocks.get.mockImplementation(() => new Promise((resolve) => { arrive = () => resolve({ items }) }))
    draw(<TakeOnPage open={null} />, client)
    await screen.findByText("Loading…")
    expect(screen.queryByText("An old prompt")).toBeNull()
    await act(async () => { arrive() })
    await screen.findByText("Job a")
    expect(screen.queryByText(/This changed/)).toBeNull()
  })

  it("leaves the button off after a fresh read brought new words, until they are said to be read", async () => {
    mocks.authFetch.mockImplementation(async () => answer(200, { taken: true }))
    const { client } = draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    settle()
    items = [job("a", { prompt: "Another prompt", fingerprint: "print-2" }), hook]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(entry("a").querySelector("pre")!.textContent).toBe("Another prompt"))
    expect(within(entry("a")).getByText("This changed while you were reading. Here it is as it is now.")).toBeTruthy()
    expect(button("a").disabled).toBe(true)
    // A press just after the words changed counts for nothing, on this entry or on one that may have moved with it.
    fireEvent.click(button("a"))
    fireEvent.click(read("a"))
    fireEvent.click(button("told"))
    await sending()
    expect([read("a").checked, button("a").disabled, mocks.authFetch.mock.calls.length]).toEqual([false, true, 0])
    settle()
    fireEvent.click(read("a"))
    fireEvent.click(button("a"))
    await waitFor(() => expect(sent()).toEqual([["/api/instruction-authors/cron/a/own", JSON.stringify({ fingerprint: "print-2" })]]))
  })

  it("does the same where the gateway refuses words that changed before the press", async () => {
    mocks.authFetch.mockImplementationOnce(async () => answer(409, { error: "changed", item: job("a", { prompt: "Another prompt", fingerprint: "print-2" }) }))
    draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    expect(screen.queryByText(/This changed/)).toBeNull()
    expect(screen.queryByRole("checkbox")).toBeNull()
    settle()
    fireEvent.click(button("a"))
    await waitFor(() => expect(entry("a").querySelector("pre")!.textContent).toBe("Another prompt"))
    expect(button("a").disabled).toBe(true)
    mocks.authFetch.mockImplementationOnce(async () => answer(200, { taken: true }))
    settle()
    fireEvent.click(read("a"))
    fireEvent.click(button("a"))
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2))
    expect(mocks.authFetch.mock.calls[1]![1].body).toBe(JSON.stringify({ fingerprint: "print-2" }))
  })

  it("puts one that is kept out later at the end, and keeps one that left elsewhere", async () => {
    const { client } = draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    items = [job("new"), hook]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(order()).toEqual(["cron/a", "board_hook/told", "cron/new"]))
    expect(within(entry("a")).getByRole("status").textContent).toBe("It is no longer on this list.")
    expect(within(entry("a")).queryByRole("button")).toBeNull()
  })

  it("says that a job or hook has no prompt of its own, and offers to let it all the same", async () => {
    items = [job("bare", { kind: "board_hook", prompt: null, writers: ["Ana"], unrecorded: false })]
    draw(<><TakeOnPage open={null} /><KeptOutLine refId="bare" hook /></>)
    await screen.findByText("It has no prompt of its own.")
    expect(entry("bare").querySelector("pre")).toBeNull()
    expect(within(entry("bare")).getByText("Ana wrote it.")).toBeTruthy()
    expect(button("bare").disabled).toBe(false)
    expect(document.querySelector("[data-kept-out-line]")!.textContent).toBe("Its agents can’t use your notes. Ana wrote it. Review")
  })

  it("asks again each time a screen opens, however lately it was read", async () => {
    items = [job("open", { stops: false })]
    const first = draw(<TakeOnPage open={null} />)
    await screen.findByText("No job or hook needs your permission.")
    first.unmount()
    items = [job("a")]
    draw(<><KeptOutRow /><TakeOnPage open={null} /></>, first.client)
    await screen.findByText("Job a")
    expect(document.querySelector("[data-kept-out]")!.textContent).toContain("1 job can’t use your notes.")
  })

  it("is not available to somebody the gateway refuses", async () => {
    mocks.get.mockRejectedValue(new ApiError(404, "Not found"))
    draw(<TakeOnPage open={null} />)
    await screen.findByText("This list is not available.")
  })

  it("says so when nothing is kept out, and the menu is not there", async () => {
    items = [job("open", { stops: false })]
    draw(<><KeptOutMenu /><TakeOnPage open={null} /></>)
    await screen.findByText("No job or hook needs your permission.")
    expect(screen.queryByRole("button", { name: "Notes menu" })).toBeNull()
  })

  it("has an address for each entry", () => {
    expect(takeOnHref({ kind: "cron", ref: "a b/c" })).toBe("/notes/take-on/cron/a%20b%2Fc")
    expect(takeOnAt(takeOnHref({ kind: "cron", ref: "a b/c" }))).toEqual({ entry: { kind: "cron", ref: "a b/c" } })
    expect(takeOnAt("/notes/take-on")).toEqual({ entry: null })
    expect(takeOnAt("/notes/all")).toBeNull()
  })
})

describe("the row in Notes", () => {
  const row = () => document.querySelector<HTMLElement>("[data-kept-out]")

  it("counts them, stays dismissed, and comes back only for another", async () => {
    const dismissed = () => localStorage.getItem("hundredfold:notes-kept-out-dismissed:v1")
    const first = draw(<KeptOutRow />)
    await waitFor(() => expect(row()?.textContent).toContain("2 jobs and hooks can’t use your notes."))
    expect(within(row()!).getByRole("link", { name: "Review" }).getAttribute("href")).toBe("/notes/take-on")
    fireEvent.click(within(row()!).getByRole("button", { name: "Dismiss" }))
    expect(row()).toBeNull()
    first.unmount()

    // One of the two leaves: the other is not another, so the row stays dismissed, and the one that left is forgotten.
    items = [hook]
    const { client } = draw(<KeptOutRow />)
    await waitFor(() => expect(dismissed()).toBe(JSON.stringify(["board_hook/told"])))
    expect(row()).toBeNull()

    // Kept out again, with the row still on screen, it is another.
    items = [job("a"), hook]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(row()?.textContent).toContain("2 jobs and hooks"))
  })

  it("names a single one by what it is", async () => {
    items = [job("a")]
    draw(<KeptOutRow />)
    await waitFor(() => expect(row()?.textContent).toContain("1 job can’t use your notes."))
  })

  it("is not drawn, and nothing asked, for a board member", async () => {
    mocks.member = { user: { id: "m" }, boards: [] }
    draw(<><KeptOutRow /><KeptOutLine refId="a" /></>)
    await act(async () => {})
    expect(mocks.get).not.toHaveBeenCalled()
    expect(row()).toBeNull()
  })
})

describe("before the operator has a note of their own", () => {
  it.each([
    ["none at all", []],
    ["only one shared with them", [{ id: "n2", role: "editor" }]],
    ["only a deleted one", [{ id: "n1", role: "owner", deletedAt: "2027-01-01T00:00:00Z" }]],
  ])("says nothing outside the list with %s, which is still there by its address", async (_which, notes) => {
    mocks.listHumanNotes.mockResolvedValue({ notes })
    draw(<><KeptOutRow /><KeptOutMenu /><KeptOutLine refId="a" /><KeptOutLine refId="told" hook /><TakeOnPage open={null} /></>)
    await screen.findByText("Job a")
    await waitFor(() => expect(mocks.listHumanNotes).toHaveBeenCalled())
    await act(async () => {})
    expect(document.querySelector("[data-kept-out], [data-kept-out-line]")).toBeNull()
    expect(screen.queryByRole("button", { name: "Notes menu" })).toBeNull()
  })
})

describe("the line on a job or a hook", () => {
  it("says why and leads to that entry", async () => {
    draw(<><KeptOutLine refId="a" /><KeptOutLine refId="told" hook /><KeptOutLine refId="told" /></>)
    await waitFor(() => expect(document.querySelectorAll("[data-kept-out-line]")).toHaveLength(2))
    const [ofJob, ofHook] = [...document.querySelectorAll<HTMLElement>("[data-kept-out-line]")]
    expect(ofJob!.textContent).toBe("Its agents can’t use your notes. Nobody is recorded as having written its prompt. Review")
    expect(ofHook!.textContent).toBe("Its agents can’t use your notes. Ana and Sam wrote its prompt. Review")
    fireEvent.click(within(ofHook!).getByRole("link", { name: "Review" }))
    expect(screen.getByTestId("where").textContent).toBe("/notes/take-on/board_hook/told")
  })
})
