import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { useState } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { requestTodoPreview } from "@/lib/todo-preview"
import { draftKey, keepDraft, readDraft } from "@/routes/memory/draft-storage"
import { record, useOutcomes } from "@/routes/memory/outcomes"
import MemberRoot from "../member-root"

/* A member who loses a board keeps their pages open. The gateway tells their socket only that what they hold changed,
 * and every later read of that board is refused, so whatever the page already holds has to be dropped. */

const gateway = vi.hoisted(() => ({
  listeners: new Set<(frame: unknown) => void>(),
  connectionSeq: 1,
  subscribe: (fn: (frame: unknown) => void) => {
    gateway.listeners.add(fn)
    return () => { gateway.listeners.delete(fn) }
  },
}))
vi.mock("@/hooks/use-gateway", () => ({
  GatewayProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useGateway: () => ({ subscribe: gateway.subscribe, connectionSeq: gateway.connectionSeq }),
}))
vi.mock("@/routes/settings-provider", () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DocumentTitle: () => null,
}))
vi.mock("@/routes/client-providers", () => ({
  QueryInvalidationBridge: () => null,
  PhoneNoticesBridge: () => null,
  TodoMentionPrefixes: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock("@/components/ui/notices", () => ({ Notices: () => null }))
const principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [{ department: "platform", role: "viewer" }] }
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal }) }))

const listMemberBoards = vi.fn()
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listMemberBoards: () => listMemberBoards() } }
})
const getWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getWorkItems: (...a: unknown[]) => getWorkItems(...a) } }
})

// What pages hold: a read of the board, which the gateway refuses once the grant is gone, and a read the member keeps,
// behind which sits a box whose words live in the component, as a chat composer's do.
const readBoard = vi.fn()
const readKept = vi.fn()
function Box() {
  const [words, setWords] = useState("")
  return <input aria-label="draft" value={words} onChange={(event) => setWords(event.target.value)} />
}
vi.mock("../member-routes", () => ({
  MemberRoutes: function Probe() {
    const lost = useQuery({ queryKey: ["work-items", "platform"], queryFn: () => readBoard() })
    const kept = useQuery({ queryKey: ["member", "chats"], queryFn: () => readKept() })
    return (
      <>
        <div data-testid="board">{(lost.data as string | undefined) ?? ""}</div>
        {kept.data ? <Box /> : <p>Loading</p>}
      </>
    )
  },
}))

/** As the gateway answers: after a moment, and a refusal carries its status. A read that resolved at once would hide a
 *  page passing through its loading state. */
const later = <T,>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 20))
const failed = (status: number) => new Promise((_resolve, reject) => setTimeout(() => reject(Object.assign(new Error(String(status)), { status })), 20))
const draft = () => (screen.getByLabelText("draft") as HTMLInputElement).value
const type = async (words: string) => fireEvent.change(await screen.findByLabelText("draft"), { target: { value: words } })

const board = (role = "viewer") => ({ department: "platform", role, prefix: "PLT" })
const send = (payload: unknown) => act(() => { for (const fn of gateway.listeners) fn({ event: "company:changed", payload }) })
const shown = () => screen.getByTestId("board").textContent

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => <QueryClientProvider client={client}><MemoryRouter><MemberRoot /></MemoryRouter></QueryClientProvider>
  const view = render(tree())
  return { client, reconnect: () => { gateway.connectionSeq += 1; view.rerender(tree()) } }
}

beforeEach(() => {
  gateway.connectionSeq = 1
  listMemberBoards.mockReset().mockResolvedValue([board()])
  readBoard.mockReset().mockImplementation(() => later("Secret plan"))
  readKept.mockReset().mockImplementation(() => later("chats"))
  getWorkItems.mockReset().mockResolvedValue({ workItems: [{ workItem: { id: "PLT-1", title: "Secret plan" } }] })
})

describe("a member's open pages when their access changes", () => {
  it("drops what was read of a board they were taken off", async () => {
    const { client } = mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    await type("half typed words")
    client.setQueryData(["work-item", "PLT-1"], "Secret plan")
    await requestTodoPreview("PLT-1")
    listMemberBoards.mockResolvedValue([])
    readBoard.mockImplementation(() => failed(404))

    send({ entity: "access" })

    await waitFor(() => expect(shown()).toBe(""))
    // What they may still read never left the screen, so nothing typed there is gone.
    expect(draft()).toBe("half typed words")
    // A page not open just now holds nothing either, and a mention preview asks again.
    expect(client.getQueryData(["work-item", "PLT-1"])).toBeUndefined()
    getWorkItems.mockResolvedValue({ workItems: [] })
    await expect(requestTodoPreview("PLT-1")).resolves.toBeNull()
  })

  it("drops the words held over that board's memory, the Memory page open or not", async () => {
    record("me", { entryId: "one", ok: false, words: "It was not pinned.", about: "Secret plan", store: "board:platform" })
    record("me", { entryId: "two", ok: false, words: "It was not pinned.", about: "Kept plan", store: "board:personal" })
    const notices = renderHook(() => useOutcomes("me"))
    const edit = (store: string) => JSON.stringify({ text: { was: "Secret plan", now: "x" }, kind: null, from: { store, private: false } })
    const [lost, kept] = [draftKey("me", "one"), draftKey("me", "two")]
    keepDraft(lost, edit("board:platform"))
    keepDraft(kept, edit("board:personal"))
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    listMemberBoards.mockResolvedValue([])

    send({ entity: "access" })

    await waitFor(() => expect(readDraft(lost)).toBe(""))
    expect(readDraft(kept)).toContain("Secret plan")
    expect(notices.result.current.map((each) => each.about)).toEqual(["Kept plan"])
  })

  it("reads again, keeping what is shown, when only a role changed", async () => {
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    listMemberBoards.mockResolvedValue([board("collaborator")])
    readBoard.mockImplementation(() => later("Secret plan, edited"))

    send({ entity: "access" })

    await waitFor(() => expect(shown()).toBe("Secret plan, edited"))
  })

  it("keeps what is shown when a read fails without being refused", async () => {
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    readBoard.mockImplementation(() => failed(500))

    send({ entity: "access" })

    await waitFor(() => expect(readBoard).toHaveBeenCalledTimes(2))
    await act(() => later(undefined))
    expect(shown()).toBe("Secret plan")
  })

  it("leaves other company changes to the cache bridge", async () => {
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    send({ entity: "calendar", owner: "user:me", kind: "block" })
    expect(readBoard).toHaveBeenCalledTimes(1)
  })

  it("finds a board lost while the socket was down", async () => {
    const { reconnect } = mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    listMemberBoards.mockResolvedValue([])
    readBoard.mockImplementation(() => failed(404))

    act(() => reconnect())

    await waitFor(() => expect(shown()).toBe(""))
  })
})
