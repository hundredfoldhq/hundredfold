import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  listHumanNotes: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, get: mocks.get, api: { ...actual.api, listHumanNotes: mocks.listHumanNotes } }
})
vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))
vi.mock("../note-shell", () => ({ useNotesShell: () => ({ stacked: false }) }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { ApiError } from "@/lib/api"
import { useFirstNoteWarning } from "../first-note"

const TITLE = "The company’s agents can read and edit your notes"
const make = vi.fn()

function Button({ closed }: { closed?: boolean }) {
  const first = useFirstNoteWarning()
  return (
    <>
      <button type="button" onClick={() => first.before(make, closed)}>New</button>
      {first.warning}
    </>
  )
}

const draw = (closed?: boolean) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Button closed={closed} /></QueryClientProvider>)
const press = () => fireEvent.click(screen.getByRole("button", { name: "New" }))
const shared = { id: "s1", role: "viewer" }

beforeEach(() => {
  mocks.member = null
  make.mockReset()
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: [shared] })
  mocks.get.mockReset().mockResolvedValue({ items: [] })
})
// The dialog is a chunk of its own: fetched before the first test, which would otherwise wait on it.
beforeAll(async () => { await preloadDialogPopup() }, 60_000)
afterEach(cleanup)

describe("before the operator's first note", () => {
  it("says who can read it, and Cancel makes nothing", async () => {
    draw()
    press()
    await screen.findByText(TITLE)
    expect(screen.getByText(/This note starts open to them\. You can lock it or close it to agents at any time\./)).toBeTruthy()
    expect(screen.getByText("What can go wrong")).toBeTruthy()
    expect(screen.getByText(/^What it reads can trick it into that/)).toBeTruthy()
    // Said once, above the press.
    expect(screen.queryByText("An agent that can read this note can repeat it elsewhere.")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
    expect(make).not.toHaveBeenCalled()
    // Still their first: said again.
    press()
    await screen.findByText(TITLE)
  })

  it("makes the note once agreed to", async () => {
    draw()
    press()
    fireEvent.click(await screen.findByRole("button", { name: "Create note" }))
    expect(make).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
  })

  it("does not say that a copy of a closed note starts open", async () => {
    draw(true)
    press()
    await screen.findByText(/this copy stays closed/)
    expect(screen.queryByText(/This note starts open/)).toBeNull()
  })

  it.each([
    ["they have a note of their own", () => mocks.listHumanNotes.mockResolvedValue({ notes: [shared, { id: "n1", role: "owner" }] })],
    ["they are not the operator", () => mocks.get.mockRejectedValue(new ApiError(404, "Not found"))],
    ["they are a board member", () => { mocks.member = { user: { id: "m" }, boards: [] } }],
  ])("is not said where %s", async (_when, arrange) => {
    arrange()
    draw()
    press()
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it("is said where that cannot be told, and one press asks once", async () => {
    mocks.listHumanNotes.mockRejectedValue(new ApiError(500, "no"))
    draw()
    press()
    press()
    await screen.findByText(TITLE)
    await act(async () => {})
    expect(mocks.listHumanNotes).toHaveBeenCalledTimes(1)
    expect(make).not.toHaveBeenCalled()
  })
})
