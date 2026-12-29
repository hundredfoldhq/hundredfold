import { findNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import { applyBlockEnvelopeToMessages, type ChatBlock } from "@/lib/blocks"
import type { DecisionWire } from "@/lib/decision-wire"
import { queryKeys } from "@/lib/query-keys"
import { comment } from "@/routes/todos/__tests__/fixtures/task-wire"
import { ChatBlockInline } from "@/components/chat/chat-blocks"
import { ChatMessages } from "@/components/chat/chat-messages"
import type { Message } from "@/lib/conversations"
import { NeedsYouDecisionEntry } from "@/routes/todos/needs-you-decision"
import { BoardCard } from "@/routes/todos/board/card"
import { CommentsSection } from "@/routes/todos/task-page/activity"
import { PropsRail } from "@/routes/todos/task-page/props-rail"
import { ChipCluster } from "@/routes/todos/task-page/chip-cluster"
import { DecisionCard } from "../decision-card"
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

function open(question = "How should the export roll out?", canAnswer = true): DecisionWire {
  return decision({ question, viewer: canAnswer ? { canAnswer } : { canAnswer, reason: "Only the operator and owners of this board can answer" } })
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

describe("a message that carries a decision block", () => {
  it("shows the card and none of the plain-text rendering the gateway stored beside it", () => {
    const messages: Message[] = [{
      id: "block-dec_0123456789ab-1",
      role: "assistant",
      content: "How should the export roll out?\n1. Every tenant tonight (recommended)\n2. Affected tenants first\nOther answers are allowed.",
      timestamp: 1,
      blocks: [{ id: "dec_0123456789ab", type: "decision", version: 1, status: "waiting", payload: decision() as never }],
    }]
    render(<QueryClientProvider client={client()}><MemoryRouter><ChatMessages messages={messages} loading={false} /></MemoryRouter></QueryClientProvider>)
    expect(screen.getByTestId("decision-card-dec_0123456789ab")).toBeTruthy()
    // The question is the card's heading and nowhere else; the numbered text is not drawn.
    expect(screen.getAllByText("How should the export roll out?")).toHaveLength(1)
    expect(screen.queryByText(/Other answers are allowed/)).toBeNull()
  })
})

describe("a decision block the card cannot read", () => {
  it("keeps the message text, since the card draws nothing and the text is the only way to see the question", () => {
    const messages: Message[] = [{
      id: "block-dec_x-1",
      role: "assistant",
      content: "How should the export roll out?\n1. A\n2. B",
      timestamp: 1,
      blocks: [{ id: "dec_x", type: "decision", version: 1, status: "waiting", payload: { question: "Q", options: [] } as never }],
    }]
    render(<QueryClientProvider client={client()}><MemoryRouter><ChatMessages messages={messages} loading={false} /></MemoryRouter></QueryClientProvider>)
    expect(screen.getByText(/How should the export roll out/)).toBeTruthy()
    expect(screen.queryByTestId("decision-card-dec_x")).toBeNull()
  })
})

describe("who answered", () => {
  it("a member reads their own answer as you and another person's by name", () => {
    member.current = { user: { id: "usr_1", displayName: "Priya" }, boards: [] } as never
    const mine = answered({ answer: { option: 2, label: "Affected tenants first", text: null, by: { name: "Priya" }, surface: "todo", at: "2026-12-14T12:08:00.000Z" } })
    const view = render(<QueryClientProvider client={client()}><DecisionCard decision={mine} surface="todo" /></QueryClientProvider>)
    expect(screen.getByTestId("decision-result").textContent).toContain("by you")
    view.unmount()
    render(<QueryClientProvider client={client()}><DecisionCard decision={answered({ answer: { ...mine.answer!, by: { name: "Sam" } } })} surface="todo" /></QueryClientProvider>)
    expect(screen.getByTestId("decision-result").textContent).toContain("by Sam")
  })
})

describe("Todo comment thread", () => {
  function thread(wire: ReturnType<typeof decision> | null) {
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
        comments: [comment("wic_000000000001", "How should the export roll out?\n1. Every tenant tonight", "2026-12-14T12:04:00.000Z", { authorKind: "operator", author: "operator", ...(wire ? { decision: wire as never } : {}) })],
        total: 1,
      },
    } as unknown as WorkItemDetailWire
    render(
      <QueryClientProvider client={client()}>
        <Notices />
        <MemoryRouter><CommentsSection detail={detail} byName={new Map()} mobile={false} /></MemoryRouter>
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

  const todoTarget = { kind: "todo" as const, workItemId: "TSK-12", commentId: "wic_000000000001" }

  it("offers Edit and Delete on an ordinary operator comment, so the checks below mean something", () => {
    thread(null)
    expect(screen.getByTestId("activity-edit-start-wic_000000000001")).toBeTruthy()
    expect(screen.getByTestId("activity-delete-wic_000000000001")).toBeTruthy()
  })

  it("offers neither Edit nor Delete on a comment whose decision is open, and keeps Reply", () => {
    thread(decision({ target: todoTarget }))
    expect(screen.queryByTestId("activity-edit-start-wic_000000000001")).toBeNull()
    expect(screen.queryByTestId("activity-delete-wic_000000000001")).toBeNull()
    expect(screen.getByTestId("activity-reply-wic_000000000001")).toBeTruthy()
  })

  it("offers Delete but never Edit once the decision is resolved", () => {
    thread(answered({ target: todoTarget }))
    expect(screen.queryByTestId("activity-edit-start-wic_000000000001")).toBeNull()
    expect(screen.getByTestId("activity-delete-wic_000000000001")).toBeTruthy()
  })

  it("says why in words when a stale page's Delete is refused because the decision is still open", async () => {
    authFetch.mockImplementation(async () => jsonResponse({ error: "Withdraw or answer the decision first", code: "decision_open" }, 409))
    thread(answered({ target: todoTarget }))
    fireEvent.click(screen.getByTestId("activity-delete-wic_000000000001"))
    fireEvent.click(screen.getByTestId("activity-delete-yes-wic_000000000001"))
    expect(await findNotice()).toBe("This comment holds an open decision. Answer or withdraw the decision first.")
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

  it("cuts a long question on the board card at three lines and keeps the whole of it as the tooltip", () => {
    const question = "Q".repeat(280)
    render(<DecisionStatusRow decision={open(question)} clamp />)
    const text = screen.getByText(question)
    expect(text.getAttribute("title")).toBe(question)
    expect(text.className).toContain("line-clamp-3")
  })

  it("says the question once on the board card, though the gateway also files it as the unblock hint", () => {
    const item = { id: "TSK-9", version: 1, title: "Roll out the export", status: "blocked", assignee: "scout", department: "platform", source: "human", sourceRef: null, createdBy: "operator", parentId: null, rootId: "TSK-9", depth: 0, dueAt: null, labels: [], blocked: false, updatedAt: "2026-12-14T08:00:00.000Z", rank: null, unblockHint: { what: "Which rollout?", who: "operator" } } as WorkItemCompactWire
    const props = { byName: new Map(), expanded: false, onToggleTree: () => {}, onOpen: () => {}, onOpenChild: () => {} }
    const plain = render(<BoardCard item={item} {...props} />)
    expect(screen.getAllByText(/Which rollout\?/)).toHaveLength(1)
    plain.unmount()
    render(<BoardCard item={{ ...item, openDecision: open("Which rollout?") }} {...props} />)
    expect(screen.getAllByText(/Which rollout\?/)).toHaveLength(1)
    expect(screen.getByTestId("decision-row-chip")).toBeTruthy()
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

describe("Todo page status", () => {
  function rail(over: Partial<WorkItemDetailWire>) {
    const workItem = {
      id: "TSK-12", version: 1, title: "Item", body: null, status: "blocked", department: null, assignee: "scout", priority: 2, rank: null,
      source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0,
      dueAt: null, createdAt: "2026-12-14T08:00:00.000Z", updatedAt: "2026-12-14T08:00:00.000Z", closedAt: null,
    } as WorkItemFullWire
    const detail = { workItem, spendUsd: 0, events: [], ...over } as unknown as WorkItemDetailWire
    render(
      <QueryClientProvider client={client()}>
        <Notices />
        <MemoryRouter><PropsRail detail={detail} byName={new Map()} departments={[]} /></MemoryRouter>
      </QueryClientProvider>,
    )
    return screen.getByTestId("rail-status").textContent ?? ""
  }

  it("reads Blocked · Waiting on you for a reader who may answer, with the question under it once (the gateway also files it as the unblock hint) and no second chip", () => {
    expect(rail({ openDecision: open(), unblockHint: { what: "How should the export roll out?", who: "operator" } } as never)).toContain("Blocked · Waiting on you")
    expect(screen.getByText("How should the export roll out?")).toBeTruthy()
    expect(screen.queryByTestId("decision-row-chip")).toBeNull()
  })

  it("reads Blocked · Waiting on the operator for a reader who may not", () => {
    expect(rail({ openDecision: open("q?", false) })).toContain("Blocked · Waiting on the operator")
  })

  it("says it in the status chip at the top of the page too, which is what a phone shows", () => {
    const workItem = { id: "TSK-12", status: "blocked", priority: 2, assignee: null, humanAssignee: null, createdBy: "operator" } as unknown as WorkItemFullWire
    const detail = { workItem, spendUsd: 0, events: [], openDecision: open("q?", false) } as unknown as WorkItemDetailWire
    render(<QueryClientProvider client={client()}><MemoryRouter><ChipCluster detail={detail} byName={new Map()} rowFor={() => undefined} mobile /></MemoryRouter></QueryClientProvider>)
    expect(screen.getByTestId("chip-status").textContent).toContain("Blocked · Waiting on the operator")
  })

  it("keeps the plain status for a blocked Todo that waits on no decision", () => {
    expect(rail({})).toBe("Blocked")
  })
})

describe("Needs-you", () => {
  const item = { id: "TSK-9", version: 1, title: "Roll out the export", status: "blocked", assignee: "scout", department: "platform", source: "human", sourceRef: null, createdBy: "operator", updatedAt: "2026-12-14T08:00:00.000Z" } as WorkItemCompactWire
  const todoTarget = { kind: "todo" as const, workItemId: "TSK-9", commentId: "wic_1" }

  function entry(wire: DecisionWire) {
    return render(
      <QueryClientProvider client={client()}>
        <Notices />
        <NeedsYouDecisionEntry item={{ ...item, openDecision: wire }} idLine="TSK-9 · blocked 1h" onOpen={vi.fn()} />
      </QueryClientProvider>,
    )
  }

  it("draws the answerable card from the Todo's own decision with no second read, and answers with the needs-you surface", async () => {
    authFetch.mockResolvedValue(jsonResponse({ decision: answered() }))
    entry(decision({ target: todoTarget }))
    expect(screen.getByRole("heading", { level: 3, name: "How should the export roll out?" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Choose option 3/ }))
    await waitFor(() => expect(screen.getByTestId("decision-result")).toBeTruthy())
    expect(authFetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse((authFetch.mock.calls[0][1] as RequestInit).body as string)).toEqual({ option: 3, surface: "needs-you" })
  })

  it("is the same card for a member: answerable when the server says so, read-only with the reason when it does not", () => {
    member.current = { user: { id: "usr_1" }, boards: [] }
    entry(decision({ target: todoTarget, viewer: { canAnswer: false, reason: "Only the operator and owners of this board can answer" } }))
    expect(authFetch).not.toHaveBeenCalled()
    expect(screen.getByTestId("decision-reason").textContent).toBe("Only the operator and owners of this board can answer")
    expect(screen.queryByRole("button", { name: /Choose option/ })).toBeNull()
    expect(screen.getByRole("button", { name: "Open Todo" })).toBeTruthy()
  })

  it("falls back to the question and state when the decision cannot be read, and still opens the Todo", () => {
    entry({ id: "dec_x", question: "Which one?", viewer: { canAnswer: true } } as never)
    expect(screen.getByTestId("decision-row-chip").textContent).toBe("Blocked · Waiting on you")
    expect(screen.getByText("Which one?")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Open Todo" })).toBeTruthy()
  })
})
