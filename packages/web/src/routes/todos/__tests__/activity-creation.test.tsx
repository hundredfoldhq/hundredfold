import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import { event } from "./fixtures/task-wire"
import { describeCreation } from "../task-page/activity-words"
import { clearAppDirectory } from "@/apps/directory"

/* The first line of the Activity tab says who made the Todo and from where, from the Todo's `source`, `sourceRef` and
 * `createdBy` alone, in plain words. No line of the tab names a bare `connector`, `session`, `system` or `agent`, and
 * every line spells Todo with its capital T (plan call C64). */

const { auth, directory, apps } = vi.hoisted(() => ({
  auth: { value: null as unknown },
  apps: { list: vi.fn() },
  directory: { listPeople: vi.fn(), getMemberPeople: vi.fn() },
}))

vi.mock("@/apps/api", () => ({ appsApi: { list: apps.list } }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listPeople: directory.listPeople, getMemberPeople: directory.getMemberPeople } }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }),
      listWorkItemAttachments: vi.fn().mockResolvedValue({ attachments: [] }),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
    },
  }
})

import { CommentsAndHistory } from "./fixtures/task-feed"
import { WHISPER_KINDS, WhisperLine } from "../task-page/whisper"

const ADA = { id: "ada1", displayName: "Ada Lovelace", initials: "AL" }
const AT = "2026-07-20T08:00:00.000Z"

function detailOf(item: Partial<WorkItemFullWire>, events: WorkItemDetailWire["events"]): WorkItemDetailWire {
  const workItem = {
    id: "TSK-12", version: 1, title: "Item", body: null, status: "backlog", department: "platform", assignee: null, priority: 2, rank: null,
    source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: AT, updatedAt: AT, closedAt: null, ...item,
  } as WorkItemFullWire
  return { workItem, spendUsd: 0, events, comments: { comments: [], total: 0 } } as unknown as WorkItemDetailWire
}

function show(detail: WorkItemDetailWire) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CommentsAndHistory detail={detail} byName={new Map([["mason", { name: "mason", displayName: "Mason" } as never]])} mobile={false} announce={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const MEMBER = {
  principal: { kind: "member", user: { id: "mia1", email: "m@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "viewer" }] },
  authState: { accountsEnabled: true, hasAccounts: true },
}

beforeEach(() => {
  auth.value = { principal: null, authState: { accountsEnabled: true, hasAccounts: true } }
  directory.listPeople.mockReset().mockResolvedValue([{ ...ADA, email: "a@example.test", instanceRole: "member", status: "active", boards: [] }])
  directory.getMemberPeople.mockReset().mockResolvedValue({ people: [ADA], employees: [] })
  clearAppDirectory()
  apps.list.mockReset().mockResolvedValue([{ id: "meal-prep", name: "Meal prep" }])
})

/** The Todo's creation line as the tab reads it: the Todo's own facts, and the `created` event the store wrote. */
function firstLine(source: string, sourceRef: string | null, createdBy: string | undefined) {
  show(detailOf({ source: source as never, sourceRef, createdBy }, [event("wie_1", "created", AT, { actor: source, detail: sourceRef ? { sourceRef } : null })]))
  return screen.getByTestId("whisper-wie_1")
}

describe("the Activity tab's first line, by where the Todo came from", () => {
  it.each([
    ["you made it", "human", null, "operator", "You created this Todo"],
    ["an agent made it from a session", "session", "session:ses_1:abc", "mason", "Mason created this Todo from a session"],
    ["a chat made it, with no agent", "session", "session:ses_1:abc", "session:ses_1", "Created in chat"],
    ["a repeating Todo made it", "connector", "calendar-series:ser_1:2026-07-20", "operator", "Created by a repeating Todo"],
    ["a cron job made it", "cron", "cron:nightly-sweep:2026-07-20T01:00:00Z", "cron:nightly-sweep", "Created by the cron job nightly-sweep"],
    ["a plugin made it", "connector", "plugin:calendar-sync:abc", "plugin:calendar-sync", "Created by the plugin calendar-sync"],
    ["Telegram made it", "connector", "telegram:chat-1:abc", "operator", "Created from Telegram"],
    ["WhatsApp made it", "connector", "whatsapp:chat-1:abc", "operator", "Created from WhatsApp"],
    ["something outside made it", "connector", "x:1", "operator", "Created from an outside service"],
    ["a delegation made it", "delegation", "delegate:ses_1:abc", "mason", "Mason created this Todo by delegating work"],
    ["a workflow made it", "workflow", null, "operator", "Created by a workflow"],
    ["a goal made it", "goal", null, "operator", "Created by a goal"],
    ["a source this version does not know made it", "teleporter", "t:1", "operator", "Created by something this version does not recognise"],
  ])("when %s", (_name, source, sourceRef, createdBy, text) => {
    expect(firstLine(source, sourceRef, createdBy).textContent).toBe(`${text}${"20 Jul"}`)
  })

  it("names a member who made it, by their name", async () => {
    show(detailOf({ source: "connector", sourceRef: "user:ada1:abc", createdBy: "user:ada1" }, [event("wie_1", "created", AT, { actor: "connector", detail: { sourceRef: "user:ada1:abc" } })]))
    await waitFor(() => expect(screen.getByTestId("whisper-wie_1").textContent).toContain("Ada Lovelace created this Todo"))
    expect(screen.getByTestId("whisper-wie_1").textContent).not.toMatch(/connector/i)
  })

  it("links the session, for the operator, and the line never names the word on its own", async () => {
    const line = firstLine("session", "session:ses_1:abc", "mason")
    expect(line.querySelector("[data-session-id='ses_1']")?.textContent).toBe("a session")
  })
})

describe("what a board member is told", () => {
  beforeEach(() => {
    auth.value = MEMBER
  })

  it.each([
    ["a cron job", "cron", "cron:nightly-sweep:x", "cron:nightly-sweep", "Created by a scheduled job"],
    ["a plugin", "connector", "plugin:calendar-sync:abc", "plugin:calendar-sync", "Created by a plugin"],
    ["the operator", "human", null, "operator", "Operator created this Todo"],
    ["an agent, with no session to open", "session", "session:ses_1:abc", "mason", "Mason created this Todo from a session"],
  ])("names no cron job or plugin, and links no session: %s", (_name, source, sourceRef, createdBy, text) => {
    const line = firstLine(source, sourceRef, createdBy)
    expect(line.textContent).toBe(`${text}20 Jul`)
    expect(line.querySelector("[data-session-id]")).toBeNull()
  })
})

/** What the member route returns of a Todo and its birth event: `source` stays, `sourceRef` is gone, and the event's actor and the
 *  Todo's `createdBy` are the creator as a member may be told (operator, an employee, a person on their boards, `agent`, `system`). */
function memberLine(source: string, createdBy: string) {
  show(detailOf({ source: source as never, sourceRef: null, createdBy }, [event("wie_1", "created", AT, { actor: createdBy, detail: null })]))
  return screen.getByTestId("whisper-wie_1")
}

describe("what a board member is told, from what the member route returns", () => {
  beforeEach(() => {
    auth.value = MEMBER
  })

  it.each([
    ["the operator, by hand", "human", "operator", "Operator created this Todo"],
    ["the operator, in a chat", "session", "operator", "Operator created this Todo"],
    ["an agent, from a session", "session", "mason", "Mason created this Todo from a session"],
    ["a session that has no agent", "session", "agent", "An agent created this Todo from a session"],
    ["a cron job", "cron", "system", "Created by a scheduled job"],
    ["a plugin", "connector", "system", "Created from an outside service"],
    ["Telegram, which a member is not told", "connector", "operator", "Created from an outside service"],
    ["a delegation", "delegation", "mason", "Mason created this Todo by delegating work"],
    ["a delegation by an agent they are not told", "delegation", "agent", "An agent created this Todo by delegating work"],
    ["a workflow", "workflow", "system", "Created by a workflow"],
    ["a goal", "goal", "system", "Created by a goal"],
    ["a source this version does not know", "teleporter", "system", "Created by something this version does not recognise"],
  ])("when %s made it", (_name, source, createdBy, text) => {
    const line = memberLine(source, createdBy)
    expect(line.textContent).toBe(`${text}20 Jul`)
    expect(line.querySelector("[data-session-id]")).toBeNull()
  })

  it("names a member who made it, by their name", async () => {
    show(detailOf({ source: "connector", sourceRef: null, createdBy: "user:ada1" }, [event("wie_1", "created", AT, { actor: "user:ada1", detail: null })]))
    await waitFor(() => expect(screen.getByTestId("whisper-wie_1").textContent).toContain("Ada Lovelace created this Todo"))
  })
})

describe("a Todo an app made", () => {
  it("names the app as it is called now", async () => {
    const line = firstLine("connector", "app:meal-prep:0123456789ab", "app:meal-prep")
    await waitFor(() => expect(line.textContent).toBe("Created by the app Meal prep20 Jul"))
  })

  it("falls back to the id once the app is gone", async () => {
    apps.list.mockResolvedValue([])
    const line = firstLine("connector", "app:meal-prep:0123456789ab", "app:meal-prep")
    await waitFor(() => expect(apps.list).toHaveBeenCalled())
    expect(line.textContent).toBe("Created by the app meal-prep20 Jul")
  })

  it("names the app as the author of its comment and on its lines, not System or its id", async () => {
    const made = detailOf({ source: "connector", sourceRef: "app:meal-prep:0123456789ab", createdBy: "app:meal-prep" }, [
      event("wie_2", "comment_added", AT, { actor: "app:meal-prep", detail: { commentId: "wic_elsewhere" } }),
      event("wie_3", "note", AT, { actor: "app:meal-prep", detail: { note: "prep moved" } }),
    ])
    made.comments = { total: 1, comments: [{ id: "wic_app", workItemId: "TSK-12", author: "app:meal-prep", authorKind: "system", body: "Prep is due.", createdAt: AT, updatedAt: AT, parentCommentId: null, editedAt: null, deletedAt: null }] } as never
    show(made)
    await waitFor(() => expect(screen.getByTestId("activity-comment-wic_app").textContent).toContain("Meal prep (app)"))
    expect(screen.getByTestId("activity-comment-wic_app").textContent).not.toContain("System")
    expect(screen.getByTestId("whisper-wie_3").textContent).toContain("Meal prep (app)")
    expect(document.body.textContent).not.toContain("app:meal-prep")
  })

  it("tells a board member that an app made it, not which", () => {
    auth.value = MEMBER
    expect(memberLine("connector", "system").textContent).toBe("Created from an outside service20 Jul")
    expect(apps.list).not.toHaveBeenCalled()
  })
})

describe("describeCreation", () => {
  it("says a source it does not know in general words, and never the source itself", () => {
    expect(describeCreation({ source: "teleporter", sourceRef: "t:1", createdBy: "operator" }, "operator"))
      .toEqual({ kind: "plain", text: "Created by something this version does not recognise" })
  })
})

describe("no line of the tab names a bare connector, session, system or agent", () => {
  const GENERIC = ["connector", "session", "system", "agent", "human", "cron", "workflow", "goal", "delegation", "reconciler", null]

  it.each([["the operator", null], ["a board member", MEMBER]])("for %s, on every kind of event", (_who, principal) => {
    if (principal) auth.value = MEMBER
    const events = WHISPER_KINDS.flatMap((kind) => GENERIC.map((actor, index) => event(`wie_${kind}_${index}`, kind, AT, { actor })))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          {events.map((item) => <WhisperLine key={item.id} event={item} byName={new Map()} />)}
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const bare = /^(connector|session|system|agent)\b/i
    expect(events.length).toBeGreaterThan(100)
    for (const item of events) {
      const text = screen.getByTestId(`whisper-${item.id}`).textContent ?? ""
      expect(text, `${item.kind} by ${item.actor}`).not.toMatch(bare)
      expect(text, `${item.kind} by ${item.actor}`).not.toMatch(/\btodo\b/)
    }
  })
})
