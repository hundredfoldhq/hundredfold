import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import { applyBlockEnvelopeToMessages, type ChatBlock } from "@/lib/blocks"
import type { OpenDecisionWire } from "@/lib/decision-wire"
import { queryKeys } from "@/lib/query-keys"
import { comment } from "@/routes/todos/__tests__/fixtures/task-wire"
import { ChatBlockInline } from "@/components/chat/chat-blocks"
import { NeedsYouDecisionEntry } from "@/routes/todos/needs-you-decision"
import { BoardCard } from "@/routes/todos/board/card"
import { CommentsSection } from "@/routes/todos/task-page/activity"
import { answered, decision, jsonResponse } from "./fixtures"
import { blockedStatusText, DecisionStatusRow } from "../decision-status"

const authFetch = vi.hoisted(() => vi.fn())
const member = vi.hoisted(() => ({ current: null as null | { user: { id: string }; boards: [] } }))
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), authFetch }))
vi.mock("@/hooks/use-principal", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/hooks/use-principal")>()), useMember: () => member.current }))
vi.mock("@/components/ui/employee-avatar", () => ({
  EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} />,
  OPERATOR_DEFAULT_EMOJI: "x",
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

beforeEach(() => {
  authFetch.mockReset()
  member.current = null
})

function client() {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  c.setQueryData(queryKeys.org.all, { departments: [], employees: [{ name: "scout", displayName: "Scout" }], hierarchy: {} })
  return c
}

function open(question = "How should the export roll out?", canAnswer = true): OpenDecisionWire {
  return { id: "dec_0123456789ab", question, state: "open", viewer: { canAnswer } }
}

describe("chat", () => {
  it("draws a decision block as the card, answerable, on the chat surface", async () => {
    authFetch.mockResolvedValue(jsonResponse({ decision: answered() }))
    const block = { id: "dec_0123456789ab", type: "decision", version: 1, status: "waiting", payload: decision() as never } as ChatBlock
    render(<QueryClientProvider client={client()}><ChatBlockInline block={block} /></QueryClientProvider>)
    fireEvent.click(screen.getByRole("button", { name: /Choose option 2/ }))
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
    expect(JSON.parse((authFetch.mock.calls[0][1] as RequestInit).body as string)).toEqual({ option: 2, surface: "chat" })
  })

  it("draws nothing for a payload the card cannot read, rather than half a card", () => {
    const block = { id: "dec_x", type: "decision", version: 1, status: "waiting", payload: { question: "Only a question" } } as ChatBlock
    const { container } = render(<QueryClientProvider client={client()}><ChatBlockInline block={block} /></QueryClientProvider>)
    expect(container.textContent).toBe("")
  })

  it("a live patch turns the open card into the answered one, in place", () => {
    const put = { op: "put" as const, block: { id: "dec_0123456789ab", type: "decision" as const, version: 1, status: "waiting" as const, payload: decision() as never } }
    const patch = { op: "patch" as const, block: { id: "dec_0123456789ab", type: "decision" as const, version: 2, status: "done" as const, payload: answered() as never } }
    const text = "How should the export roll out?\n1. Every tenant tonight"
    let messages = applyBlockEnvelopeToMessages([], put, text, 1)
    messages = applyBlockEnvelopeToMessages(messages, patch, "", 2)
    expect(messages).toHaveLength(1)
    const block = messages[0].blocks![0]
    expect(block.status).toBe("done")
    render(<QueryClientProvider client={client()}><ChatBlockInline block={block} /></QueryClientProvider>)
    expect(screen.getByTestId("decision-result").textContent).toContain("Answered: 2 · Affected tenants first")
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })
})

describe("Todo comment thread", () => {
  function thread(wire: ReturnType<typeof decision>) {
    const item = {
      id: "TSK-12", version: 1, title: "Item", body: null, status: "blocked", department: null,
      assignee: null, priority: 2, rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null,
      createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
      createdAt: "2026-12-14T08:00:00.000Z", updatedAt: "2026-12-14T08:00:00.000Z", closedAt: null,
    } as WorkItemFullWire
    const detail = {
      workItem: item,
      spendUsd: 0,
      events: [],
      comments: {
        comments: [comment("wic_000000000001", "How should the export roll out?\n1. Every tenant tonight", "2026-12-14T12:04:00.000Z", { decision: wire as never })],
        total: 1,
      },
    } as unknown as WorkItemDetailWire
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter><CommentsSection detail={detail} byName={new Map()} mobile={false} announce={vi.fn()} /></MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it("shows the card for the operator, who may answer it on the Todo surface", async () => {
    authFetch.mockImplementation(async (path: string) => (path.endsWith("/answer") ? jsonResponse({ decision: answered({ target: { kind: "todo", workItemId: "TSK-12", commentId: "wic_000000000001" } }) }) : jsonResponse({ error: "not found" }, 404)))
    thread(decision({ target: { kind: "todo", workItemId: "TSK-12", commentId: "wic_000000000001" } }))
    expect(screen.getByTestId("activity-decision-wic_000000000001")).toBeTruthy()
    expect(screen.getByText("Blocks TSK-12 until answered")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Choose option 1/ }))
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
    const answerCall = authFetch.mock.calls.find(([path]) => (path as string).endsWith("/answer"))!
    expect(JSON.parse((answerCall[1] as RequestInit).body as string)).toEqual({ option: 1, surface: "todo" })
  })

  it("shows a member who is not an owner the same card read-only, with the reason", () => {
    thread(decision({ target: { kind: "todo", workItemId: "TSK-12", commentId: "wic_000000000001" }, viewer: { canAnswer: false, reason: "Only the operator and owners of this board can answer" } }))
    expect(screen.getByTestId("decision-reason").textContent).toBe("Only the operator and owners of this board can answer")
    expect(screen.queryByRole("button", { name: /Choose option/ })).toBeNull()
    expect(screen.queryByTestId("decision-send")).toBeNull()
  })

  it("keeps the comment's text when the card cannot read the decision", () => {
    thread({ id: "dec_x" } as never)
    expect(screen.queryByTestId("activity-decision-wic_000000000001")).toBeNull()
    expect(screen.getByText(/How should the export roll out/)).toBeTruthy()
  })
})

describe("the compact row: board card and Todo page", () => {
  it("says whose move it is in words, as the reader may or may not answer", () => {
    expect(blockedStatusText(open())).toBe("Blocked · Waiting on you")
    expect(blockedStatusText(open("q", false))).toBe("Blocked · Waiting on the operator")
    expect(blockedStatusText(undefined)).toBeNull()
  })

  it("shows the question and the state chip, and nothing to click", () => {
    render(<DecisionStatusRow decision={open()} />)
    expect(screen.getByTestId("decision-row-chip").textContent).toBe("Blocked · Waiting on you")
    expect(screen.getByText("How should the export roll out?")).toBeTruthy()
    expect(screen.queryAllByRole("button")).toHaveLength(0)
  })

  it("is a row on the board card of a Todo with an open decision, and absent on one without", () => {
    const item = { id: "TSK-9", version: 1, title: "Roll out the export", status: "blocked", assignee: "scout", department: "platform", source: "human", sourceRef: null, createdBy: "operator", parentId: null, rootId: "TSK-9", depth: 0, dueAt: null, labels: [], blocked: false, updatedAt: "2026-12-14T08:00:00.000Z", rank: null } as WorkItemCompactWire
    const props = { byName: new Map(), expanded: false, onToggleTree: () => {}, onOpen: () => {}, onOpenChild: () => {} }
    const withDecision = render(<BoardCard item={{ ...item, openDecision: open("q?", false) }} {...props} />)
    expect(screen.getByTestId("decision-row-chip").textContent).toBe("Blocked · Waiting on the operator")
    withDecision.unmount()
    render(<BoardCard item={item} {...props} />)
    expect(screen.queryByTestId("decision-row-chip")).toBeNull()
  })
})

describe("Needs-you", () => {
  const item = { id: "TSK-9", version: 1, title: "Roll out the export", status: "blocked", assignee: "scout", department: "platform", source: "human", sourceRef: null, createdBy: "operator", updatedAt: "2026-12-14T08:00:00.000Z" } as WorkItemCompactWire

  function entry() {
    return render(
      <QueryClientProvider client={client()}>
        <NeedsYouDecisionEntry item={item} decision={open()} idLine="TSK-9 · blocked 1h" onOpen={vi.fn()} />
      </QueryClientProvider>,
    )
  }

  it("shows the full card inline for the operator and answers with the needs-you surface", async () => {
    authFetch.mockImplementation(async (path: string, init: RequestInit) =>
      init.method === "POST" ? jsonResponse({ decision: answered() }) : jsonResponse({ decision: decision({ target: { kind: "todo", workItemId: "TSK-9", commentId: "c" } }) }),
    )
    entry()
    const row = await screen.findByRole("button", { name: /Choose option 3/ })
    expect(screen.getByRole("heading", { level: 3, name: "How should the export roll out?" })).toBeTruthy()
    fireEvent.click(row)
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
    const post = authFetch.mock.calls.find(([, init]) => (init as RequestInit).method === "POST")!
    expect(JSON.parse((post[1] as RequestInit).body as string)).toEqual({ option: 3, surface: "needs-you" })
  })

  it("shows a member the question and the state in words, asks for nothing it cannot read, and offers the Todo", () => {
    member.current = { user: { id: "usr_1" }, boards: [] }
    entry()
    expect(authFetch).not.toHaveBeenCalled()
    expect(screen.getByTestId("decision-row-chip").textContent).toBe("Blocked · Waiting on you")
    expect(screen.getByRole("button", { name: "Open Todo" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Choose option/ })).toBeNull()
  })
})
