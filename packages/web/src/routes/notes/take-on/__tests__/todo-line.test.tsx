import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { TodoAuthors } from "../api"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  authFetch: vi.fn(),
  listHumanNotes: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
}))

vi.mock("@/lib/api", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/api")>(), get: mocks.get, api: { ...(await importOriginal<typeof import("@/lib/api")>()).api, listHumanNotes: mocks.listHumanNotes } }))
vi.mock("@/lib/auth", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/auth")>(), authFetch: mocks.authFetch }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { ApiError } from "@/lib/api"
import { TodoNotesLine } from "../todo-line"

const unrecorded = (body: string, fingerprint: string): TodoAuthors => ({
  state: "unrecorded", fingerprint,
  texts: [{ kind: "todo", name: "Move the desks", text: body }, { kind: "comment", text: "Mind the stairs" }, { kind: "project", name: "Office", text: "" }],
})
let state: TodoAuthors = { state: "clear" }
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
/** Time passes, so that the words in the dialog have settled. */
let skipped = 0
const settle = () => { skipped += 1000 }
const line = () => document.querySelector<HTMLElement>("[data-kept-out-todo]")

beforeEach(() => {
  mocks.member = null
  state = unrecorded("Bring tape", "print-1")
  mocks.get.mockReset().mockImplementation(async () => state)
  mocks.authFetch.mockReset()
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: [{ id: "n1", role: "owner" }] })
  const now = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => now() + skipped)
})
// The dialog is a chunk of its own: fetched before the first test, which would otherwise wait on it.
beforeAll(async () => { await preloadDialogPopup() }, 60_000)
afterEach(() => {
  cleanup()
  vi.mocked(Date.now).mockRestore()
})

const draw = (status = "backlog") =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TodoNotesLine todoId="OPS-1" status={status} heading={<h2>Dispatch</h2>} /></QueryClientProvider>)
const allow = () => screen.getByRole("button", { name: "Let its agents use my notes" })

describe("the line on a Todo", () => {
  it("says in one line that somebody else wrote on it, with why behind a press and nothing to do", async () => {
    state = { state: "somebody_else" }
    draw()
    await waitFor(() => expect(line()?.textContent).toBe("Its agents can’t use your notes. Why?"))
    expect(screen.getByRole("heading", { name: "Dispatch" })).toBeTruthy()
    expect(screen.queryByText(/Somebody else wrote/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Why?" }))
    expect(await screen.findByText("Somebody else wrote on it, or described its project.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Let its agents use my notes" })).toBeNull()
  })

  it.each(["done", "cancelled"])("says nothing on a %s Todo, and asks nothing about it", async (status) => {
    draw(status)
    await waitFor(() => expect(mocks.listHumanNotes).toHaveBeenCalled())
    await act(async () => {})
    expect(line()).toBeNull()
    expect(screen.queryByRole("heading")).toBeNull()
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it("says nothing before the operator has a note of their own", async () => {
    mocks.listHumanNotes.mockResolvedValue({ notes: [] })
    draw()
    await waitFor(() => expect(mocks.listHumanNotes).toHaveBeenCalled())
    await act(async () => {})
    expect(line()).toBeNull()
    expect(mocks.get).not.toHaveBeenCalled()
  })

  it("shows all that is not recorded before letting, and then goes", async () => {
    mocks.authFetch.mockImplementation(async () => { state = { state: "clear" }; return answer(200, { taken: true }) })
    draw()
    await waitFor(() => expect(line()?.textContent).toBe("Its agents can’t use your notes. Review"))
    expect(screen.queryByText("Bring tape")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Review" }))
    expect(await screen.findByText(/^Nobody is recorded as having written some of it\. Read it first\./)).toBeTruthy()
    for (const words of ["Title and description: Move the desks", "Bring tape", "Comment", "Mind the stairs", "Project: Office", "No description."]) {
      expect(await screen.findByText(words)).toBeTruthy()
    }
    // A press just after the words appeared counts for nothing.
    fireEvent.click(allow())
    // Long enough for a press that was counted to have sent its request.
    await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 20) }))
    expect(mocks.authFetch).not.toHaveBeenCalled()
    settle()
    fireEvent.click(allow())
    await waitFor(() => expect(line()).toBeNull())
    const [url, init] = mocks.authFetch.mock.calls[0]!
    expect([url, init.body]).toEqual(["/api/instruction-authors/todo/OPS-1/own", JSON.stringify({ fingerprint: "print-1" })])
    expect(screen.queryByText("Bring tape")).toBeNull()
  })

  it("shows the new text where it changed meanwhile, and leaves the button off until it is said to be read", async () => {
    mocks.authFetch.mockImplementationOnce(async () => answer(409, { error: "changed", todo: unrecorded("Bring paint", "print-2") }))
    draw()
    fireEvent.click(await screen.findByRole("button", { name: "Review" }))
    await screen.findByText("Bring tape")
    settle()
    fireEvent.click(allow())
    await screen.findByText("Bring paint")
    expect(screen.getByText("This changed while you were reading. Here it is as it is now.")).toBeTruthy()
    expect((allow() as HTMLButtonElement).disabled).toBe(true)
    mocks.authFetch.mockImplementationOnce(async () => answer(200, { taken: true }))
    settle()
    fireEvent.click(screen.getByRole("checkbox", { name: "I’ve read the new version" }))
    fireEvent.click(allow())
    await waitFor(() => expect(mocks.authFetch).toHaveBeenCalledTimes(2))
    expect(mocks.authFetch.mock.calls[1]![1].body).toBe(JSON.stringify({ fingerprint: "print-2" }))
  })

  it.each([
    ["somebody else has written on it", { state: "somebody_else" } as TodoAuthors],
    ["it is clear", { state: "clear" } as TodoAuthors],
  ])("does not open the review again by itself once %s and it is not recorded again", async (_when, between) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><TodoNotesLine todoId="OPS-1" status="backlog" /></QueryClientProvider>)
    fireEvent.click(await screen.findByRole("button", { name: "Review" }))
    await screen.findByText("Bring tape")
    state = between
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByText("Bring tape")).toBeNull())
    state = unrecorded("Bring rope", "print-3")
    await act(() => client.invalidateQueries())
    await screen.findByRole("button", { name: "Review" })
    await act(async () => {})
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("does not open the review again by itself after the Todo was finished and reopened", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const lineOf = (status: string) => <QueryClientProvider client={client}><TodoNotesLine todoId="OPS-1" status={status} /></QueryClientProvider>
    const view = render(lineOf("backlog"))
    fireEvent.click(await screen.findByRole("button", { name: "Review" }))
    await screen.findByText("Bring tape")
    view.rerender(lineOf("done"))
    await waitFor(() => expect(screen.queryByText("Bring tape")).toBeNull())
    view.rerender(lineOf("backlog"))
    await screen.findByRole("button", { name: "Review" })
    await act(async () => {})
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("closes the review where somebody else has written meanwhile", async () => {
    mocks.authFetch.mockImplementationOnce(async () => answer(409, { error: "somebody", todo: { state: "somebody_else" } }))
    draw()
    fireEvent.click(await screen.findByRole("button", { name: "Review" }))
    await screen.findByRole("button", { name: "Let its agents use my notes" })
    settle()
    fireEvent.click(allow())
    await waitFor(() => expect(line()?.textContent).toBe("Its agents can’t use your notes. Why?"))
    expect(screen.queryByText("Bring tape")).toBeNull()
  })

  it.each([
    ["nobody is kept out", () => { state = { state: "clear" } }],
    ["the reader is not the operator", () => mocks.get.mockRejectedValue(new ApiError(404, "Not found"))],
  ])("is not there where %s", async (_when, arrange) => {
    arrange()
    draw()
    await waitFor(() => expect(mocks.get).toHaveBeenCalled())
    await act(async () => {})
    expect(line()).toBeNull()
  })

  it("asks nothing for a board member", async () => {
    mocks.member = { user: { id: "m" }, boards: [] }
    draw()
    await act(async () => {})
    expect(mocks.get).not.toHaveBeenCalled()
  })
})
