import type { ReactNode } from "react"
import { act, renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GatewayEvent, GatewayEventListener } from "@hundredfold/gateway-events"
import { useQueryInvalidation } from "@/hooks/use-query-invalidation"
import { HUMAN_NOTES_KEY } from "../people"
import { useAcceptSavedNote } from "../note-shell"
import { useNoteNames } from "../use-note-names"

const mocks = vi.hoisted(() => ({
  listNotes: vi.fn(),
  listHumanNotes: vi.fn(),
  member: null as null | object,
  emit: undefined as undefined | ((event: string, payload: unknown) => void),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listNotes: mocks.listNotes, listHumanNotes: mocks.listHumanNotes } }
})
vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    subscribe: (listener: GatewayEventListener) => {
      mocks.emit = (event, payload) => listener({ event, payload } as GatewayEvent)
      return () => { mocks.emit = undefined }
    },
  }),
}))

const AGENT = "note:knowledge/product/a.md"
const PERSON = "note:people/n1"
const agentNote = { path: "knowledge/product/a.md", title: "Harvest calendar", preview: "", folder: "product", updatedAt: "2026-07-14T08:42:00.000Z", revision: "1", body: "" }
const personNote = { id: "n1", title: "Garden plan", folder: "", updatedAt: "2026-07-14T08:42:00.000Z", preview: "", hasCanvas: true, role: "editor" }
const tab = (id: string) => ({ id, title: "Note" })

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const hook = renderHook(() => {
    useQueryInvalidation()
    return { name: useNoteNames([AGENT, PERSON]), accept: useAcceptSavedNote() }
  }, { wrapper })
  return { client, hook, named: (id: string) => hook.result.current.name(tab(id)) }
}

beforeEach(() => {
  mocks.member = null
  mocks.listNotes.mockReset().mockResolvedValue({ notes: [agentNote], folders: [] })
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: [personNote] })
})

describe("what a note's tab is called", () => {
  it("takes the title and the icon from the lists, and a rename at once", async () => {
    const { hook, named } = setup()

    await waitFor(() => expect(named(AGENT).title).toBe("Harvest calendar"))
    await waitFor(() => expect(named(PERSON)).toEqual({ id: PERSON, title: "Garden plan", noteLook: "canvas" }))
    act(() => hook.result.current.accept({ ...agentNote, title: "Orchard calendar" }))
    await waitFor(() => expect(named(AGENT).title).toBe("Orchard calendar"))
  })

  it("drops a title from memory the moment the reader loses the note, before the list is read again", async () => {
    const { client, named } = setup()
    await waitFor(() => expect(named(PERSON).title).toBe("Garden plan"))
    // The next read never answers, so only the event can have taken the title away.
    mocks.listHumanNotes.mockReturnValue(new Promise(() => {}))

    act(() => mocks.emit?.("human-notes:changed", { id: "n1", action: "gone" }))

    await waitFor(() => expect(named(PERSON).title).toBe("Note"))
    expect(client.getQueryData(HUMAN_NOTES_KEY)).toEqual([])
  })

  it("asks for no agents' notes on a board member's behalf", async () => {
    mocks.member = { user: { id: "u1" } }
    const { named } = setup()

    await waitFor(() => expect(named(PERSON).title).toBe("Garden plan"))
    expect(named(AGENT).title).toBe("Note")
    expect(mocks.listNotes).not.toHaveBeenCalled()
  })

  it("answers none while the gateway has no route for people's notes", async () => {
    const { ApiError } = await import("@/lib/api")
    mocks.listHumanNotes.mockRejectedValue(new ApiError(404, "Not found"))
    const { client, named } = setup()

    await waitFor(() => expect(client.getQueryData(HUMAN_NOTES_KEY)).toEqual([]))
    expect(named(PERSON).title).toBe("Note")
  })
})
