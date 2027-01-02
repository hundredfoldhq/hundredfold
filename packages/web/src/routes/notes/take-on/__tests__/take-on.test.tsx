import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { JobOrHook } from "../api"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  authFetch: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
}))

vi.mock("@/lib/api", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/api")>(), get: mocks.get }))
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
})
afterEach(cleanup)

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function draw(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}<Where /></MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

const entry = (ref: string) => document.querySelector<HTMLElement>(`[data-take-on$="/${ref}"]`)!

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

  it("takes one on for the text shown, and drops it from the list", async () => {
    mocks.authFetch.mockImplementation(async () => { items = [hook]; return answer(200, { taken: true }) })
    draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    fireEvent.click(within(entry("a")).getByRole("button", { name: "Let its agents use my notes" }))
    await waitFor(() => expect(screen.queryByText("Job a")).toBeNull())
    const [url, init] = mocks.authFetch.mock.calls[0]!
    expect([url, init.method, init.body]).toEqual(["/api/instruction-authors/cron/a/own", "POST", JSON.stringify({ fingerprint: "print-a" })])
  })

  it("shows the new text in place where the prompt changed meanwhile, says so, and offers the button again", async () => {
    mocks.authFetch.mockImplementationOnce(async () => answer(409, { error: "changed", item: job("a", { prompt: "Another prompt", fingerprint: "print-2" }) }))
    draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    expect(screen.queryByText(/prompt changed/)).toBeNull()
    fireEvent.click(within(entry("a")).getByRole("button", { name: "Let its agents use my notes" }))
    await waitFor(() => expect(entry("a").querySelector("pre")!.textContent).toBe("Another prompt"))
    expect(within(entry("a")).getByText("The prompt changed while you were reading. This is the new text.")).toBeTruthy()
    mocks.authFetch.mockImplementationOnce(async () => answer(200, { taken: true }))
    fireEvent.click(within(entry("a")).getByRole("button", { name: "Let its agents use my notes" }))
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2))
    expect(mocks.authFetch.mock.calls[1]![1].body).toBe(JSON.stringify({ fingerprint: "print-2" }))
  })

  it("says so too when a fresh read brought the new text before the press", async () => {
    const { client } = draw(<TakeOnPage open={null} />)
    await screen.findByText("Job a")
    items = [job("a", { prompt: "Another prompt", fingerprint: "print-2" }), hook]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(within(entry("a")).getByText(/prompt changed/)).toBeTruthy())
  })

  it("is not available to somebody the gateway refuses", async () => {
    mocks.get.mockRejectedValue(new ApiError(404, "Not found"))
    draw(<TakeOnPage open={null} />)
    await screen.findByText("This list is not available.")
  })

  it("says so when nothing is kept out, and the menu is not there", async () => {
    items = [job("open", { stops: false })]
    draw(<><KeptOutMenu /><TakeOnPage open={null} /></>)
    await screen.findByText("Every job and hook can use your notes.")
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
