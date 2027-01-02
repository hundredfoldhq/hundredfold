import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createMemberSource, MEMBER_REFUSAL } from "../member-source"
import type { SessionTreeWire } from "../session-tree-api"
import { todoSessionCandidates } from "../session-tag-candidates"

const request = vi.hoisted(() => vi.fn())
vi.mock("../gateway-transport", () => ({ gatewayTransport: () => ({ request }) }))

function ok(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

function calls(): { path: string; method: string; body: unknown }[] {
  return request.mock.calls.map(([path, init]) => ({
    path: path as string,
    method: ((init as RequestInit | undefined)?.method ?? "GET").toUpperCase(),
    body: typeof (init as RequestInit | undefined)?.body === "string" ? JSON.parse((init as RequestInit).body as string) : undefined,
  }))
}

const lost = vi.fn()
const source = createMemberSource(lost)
const json = { headers: { "Content-Type": "application/json" } }

beforeEach(() => {
  request.mockImplementation(async () => ok({}))
})
afterEach(() => vi.clearAllMocks())

describe("member request source", () => {
  it("reads the time zone from the member's own route, and refuses to change it from a shared surface", async () => {
    await source("/api/account/time-zone", { method: "GET" })
    expect(calls()).toEqual([{ path: "/api/member/time-zone", method: "GET", body: undefined }])
    expect((await source("/api/account/time-zone", { method: "PATCH", body: "{}" })).status).toBe(403)
  })

  it("reads projects on the member's route, and a project's or a department's list on that department's board", async () => {
    await source("/api/projects?includeArchived=true", { method: "GET" })
    await source("/api/work-items?status=backlog&rootDepartment=platform&rootsOnly=true", { method: "GET" })
    await source("/api/work-items?status=backlog&department=platform%3Awebsite&rootsOnly=true", { method: "GET" })
    expect(calls().map((call) => call.path)).toEqual([
      "/api/member/projects?includeArchived=true",
      "/api/member/boards/platform/todos?status=backlog&rootsOnly=true",
      "/api/member/boards/platform/todos?status=backlog&rootsOnly=true&is.project=platform%3Awebsite",
    ])
  })

  it("sends people's notes as they are asked, and nothing of the agents' notes", async () => {
    const asked = [
      "GET /api/human-notes", "GET /api/human-notes?q=fair", "POST /api/human-notes", "PATCH /api/human-notes/abc",
      "PUT /api/human-notes/abc/people/slot", "DELETE /api/human-notes/abc/people/slot", "GET /api/human-notes/abc/changes",
    ]
    for (const call of asked) {
      const [method, path] = call.split(" ")
      await source(path!, { method })
    }
    expect(calls().map((call) => `${call.method} ${call.path}`)).toEqual(asked)
    request.mockClear()
    for (const path of ["/api/notes", "/api/notes/read?path=a.md", "/api/human-notes-else"]) expect((await source(path, { method: "GET" })).status).toBe(403)
    expect(request).not.toHaveBeenCalled()
  })

  it("sends the memory page's calls to the member's own memory routes, and nothing else of memory", async () => {
    await source("/api/memory/entries?q=a&store=board%3Asupport", { method: "GET" })
    await source("/api/memory/stores", { method: "GET" })
    await source("/api/memory/activity?limit=5", { method: "GET" })
    await source("/api/memory/entries", { method: "POST", ...json, body: JSON.stringify({ store: "support", text: "a" }) })
    await source("/api/memory/entries/mem_1/pin", { method: "PUT", ...json, body: JSON.stringify({ pinned: true }) })
    expect(calls().map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/member/memory/entries?q=a&store=board%3Asupport",
      "GET /api/member/memory/stores",
      "GET /api/member/memory/activity?limit=5",
      "POST /api/member/memory/entries",
      "PUT /api/member/memory/entries/mem_1/pin",
    ])
    for (const path of ["/api/memory/status", "/api/memory/scope", "/api/memory/recall", "/api/memory/adopt"]) {
      expect((await source(path, { method: "GET" })).status, path).toBe(403)
    }
  })

  it("asks for a board of the member's own, and its private setting, on the member's routes", async () => {
    await source("/api/boards/personal", { method: "GET" })
    await source("/api/boards", { method: "POST", ...json, body: JSON.stringify({ name: "Side" }) })
    await source("/api/departments/side", { method: "PATCH", ...json, body: JSON.stringify({ private: false, confirm: true }) })
    expect(calls()).toEqual([
      { path: "/api/member/boards/personal", method: "GET", body: undefined },
      { path: "/api/member/boards", method: "POST", body: { name: "Side" } },
      { path: "/api/member/boards/side/privacy", method: "PATCH", body: { private: false, confirm: true } },
    ])
  })

  it("lists the member's boards as department rows, marking the private ones that are theirs", async () => {
    request.mockImplementation(async () => ok({ boards: [
      { department: "personal", role: "owner", private: true, personal: true },
      { department: "kitchen", role: "editor", private: true },
      { department: "ops", role: "owner" },
    ] }))
    const res = await source("/api/departments?includeArchived=true", { method: "GET" })
    const { departments } = (await res.json()) as { departments: Record<string, unknown>[] }
    expect(departments.map((d) => [d.slug, d.private, d.personal, d.owned])).toEqual([
      ["personal", true, true, true], ["kitchen", true, false, false], ["ops", false, false, false],
    ])
  })

  it("reads a board through the member board route, keeping the query", async () => {
    await source("/api/work-items?department=platform&rootsOnly=true&status=backlog&limit=20", { method: "GET" })
    expect(calls()).toEqual([{ path: "/api/member/boards/platform/todos?rootsOnly=true&status=backlog&limit=20", method: "GET", body: undefined }])
  })

  it("reads a sub-board on the board its anchor Todo is on, with no department asked for", async () => {
    request.mockImplementation(async (path: string) => (path === "/api/member/todos/A-1" ? ok({ workItem: { id: "A-1", department: "platform" } }) : ok({ workItems: [], total: 0 })))
    await source("/api/work-items?descendantOf=A-1&status=backlog&limit=20", { method: "GET" })
    await source("/api/work-items?parent=A-1&status=backlog", { method: "GET" })
    expect(calls().map((c) => c.path)).toEqual([
      "/api/member/todos/A-1",
      "/api/member/boards/platform/todos?descendantOf=A-1&status=backlog&limit=20",
      "/api/member/todos/A-1",
      "/api/member/boards/platform/todos?parent=A-1&status=backlog",
    ])
  })

  it("resolves the board once for the columns it asks for at once, and looks again for the next read", async () => {
    request.mockImplementation(async (path: string) => {
      if (path === "/api/member/todos/C-1") return ok({ workItem: { id: "C-1", department: "design", rootId: "R-1" } })
      if (path === "/api/member/todos/R-1") return ok({ workItem: { id: "R-1", department: "ops", rootId: "R-1" } })
      return ok({ workItems: [], total: 0 })
    })
    const statuses = ["backlog", "executing", "in_review", "blocked", "done", "cancelled"]
    await Promise.all(statuses.map((status) => source(`/api/work-items?descendantOf=C-1&status=${status}&limit=20`, { method: "GET" })))
    const lookups = () => calls().map((c) => c.path).filter((path) => path.startsWith("/api/member/todos/"))
    // The Todo and its root, read once for all six columns (not twelve reads).
    expect(lookups().sort()).toEqual(["/api/member/todos/C-1", "/api/member/todos/R-1"])
    expect(calls().filter((c) => c.path.startsWith("/api/member/boards/ops/todos"))).toHaveLength(6)
    request.mockClear()
    await source("/api/work-items?descendantOf=C-1&status=backlog", { method: "GET" })
    expect(lookups().sort()).toEqual(["/api/member/todos/C-1", "/api/member/todos/R-1"])
  })

  it("does not remember a failed lookup: the next read asks again", async () => {
    let anchorOk = false
    request.mockImplementation(async (path: string) => {
      if (path === "/api/member/todos/A-1") return anchorOk ? ok({ workItem: { id: "A-1", department: "platform" } }) : ok({}, 404)
      return ok({ workItems: [], total: 0 })
    })
    const first = await source("/api/work-items?descendantOf=A-1&status=backlog", { method: "GET" })
    expect(((await first.json()) as { total: number }).total).toBe(0)
    anchorOk = true
    await source("/api/work-items?descendantOf=A-1&status=backlog", { method: "GET" })
    expect(calls().some((c) => c.path.startsWith("/api/member/boards/platform/todos"))).toBe(true)
  })

  it("reads a sub-board on its anchor's root's board, not the anchor's own department", async () => {
    request.mockImplementation(async (path: string) => {
      if (path === "/api/member/todos/C-1") return ok({ workItem: { id: "C-1", department: "design", rootId: "R-1" } })
      if (path === "/api/member/todos/R-1") return ok({ workItem: { id: "R-1", department: "ops", rootId: "R-1" } })
      return ok({ workItems: [], total: 0 })
    })
    await source("/api/work-items?descendantOf=C-1&limit=20", { method: "GET" })
    expect(calls().map((c) => c.path)).toEqual([
      "/api/member/todos/C-1",
      "/api/member/todos/R-1",
      "/api/member/boards/ops/todos?descendantOf=C-1&limit=20",
    ])
  })

  it("answers a sub-board whose root the member cannot read with an empty list", async () => {
    request.mockImplementation(async (path: string) => (path === "/api/member/todos/C-1" ? ok({ workItem: { id: "C-1", department: "design", rootId: "R-1" } }) : ok({ error: "not found" }, 404)))
    const res = await source("/api/work-items?descendantOf=C-1", { method: "GET" })
    expect(await res.json()).toMatchObject({ workItems: [], total: 0 })
  })

  it("answers a sub-board whose anchor the member cannot read with an empty list", async () => {
    request.mockImplementation(async () => ok({ error: "not found" }, 404))
    const res = await source("/api/work-items?descendantOf=A-1&status=backlog", { method: "GET" })
    expect(await res.json()).toMatchObject({ workItems: [], total: 0 })
    expect(calls().map((c) => c.path)).toEqual(["/api/member/todos/A-1"])
  })

  it("reads the Todos a member filed on a board that have left their boards through that board's moved route", async () => {
    await source("/api/work-items?movedOff=true&department=platform", { method: "GET" })
    expect(calls()).toEqual([{ path: "/api/member/boards/platform/moved", method: "GET", body: undefined }])
  })

  it("answers a list with no board, an id list or the attention feed locally, without a request", async () => {
    for (const path of ["/api/work-items?status=backlog", "/api/work-items?ids=A-1,A-2", "/api/work-items?needsAttentionFor=me&department=platform"]) {
      const res = await source(path, { method: "GET" })
      expect(await res.json()).toMatchObject({ workItems: [], total: 0 })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("maps detail, tree, comments and attachments onto /api/member/todos", async () => {
    await source("/api/work-items/A-1", { method: "GET" })
    await source("/api/work-items/A-1/tree", { method: "GET" })
    await source("/api/work-items/A-1/comments?limit=5", { method: "GET" })
    await source("/api/work-items/A-1/attachments?includeSuperseded=1", { method: "GET" })
    await source("/api/work-items/A-1/attachments/att_1", { method: "GET" })
    expect(calls().map((c) => c.path)).toEqual([
      "/api/member/todos/A-1",
      "/api/member/todos/A-1/tree",
      "/api/member/todos/A-1/comments?limit=5",
      "/api/member/todos/A-1/attachments?includeSuperseded=1",
      "/api/member/todos/A-1/attachments/att_1",
    ])
  })

  it("passes a member attachment's own route through to the transport on GET, and refuses any other verb or shape", async () => {
    request.mockImplementation(async () => new Response("bytes", { status: 200 }))
    const res = await source("/api/member/todos/A-1/attachments/att_1?inline=1", { method: "GET" })
    expect(res.status).toBe(200)
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/attachments/att_1?inline=1", method: "GET", body: undefined }])
    request.mockClear()
    for (const [method, path] of [["DELETE", "/api/member/todos/A-1/attachments/att_1"], ["POST", "/api/member/todos/A-1/attachments/att_1"], ["GET", "/api/member/todos/A-1/secrets/att_1"], ["GET", "/api/member/boards/a/todos"]] as const) {
      expect((await source(path, { method })).status, `${method} ${path}`).toBe(403)
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("forwards a HEAD on an attachment, by either route, so the viewer's header probe reaches the member route", async () => {
    request.mockImplementation(async () => new Response(null, { status: 200 }))
    await source("/api/member/todos/A-1/attachments/att_1", { method: "HEAD" })
    await source("/api/work-items/A-1/attachments/att_1", { method: "HEAD" })
    expect(calls()).toEqual([
      { path: "/api/member/todos/A-1/attachments/att_1", method: "HEAD", body: undefined },
      { path: "/api/member/todos/A-1/attachments/att_1", method: "HEAD", body: undefined },
    ])
    request.mockClear()
    for (const [method, path] of [["HEAD", "/api/member/todos/A-1/secrets/att_1"], ["HEAD", "/api/member/todos/A-1/comments"], ["HEAD", "/api/member/boards/a/todos"]] as const) {
      expect((await source(path, { method })).status, `${method} ${path}`).toBe(403)
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("answers the session list with none, and the session tree with an empty tree the page can read", async () => {
    expect(await (await source("/api/work-items/A-1/sessions", { method: "GET" })).json()).toEqual([])
    const tree = (await (await source("/api/work-items/A-1/sessions?tree=1", { method: "GET" })).json()) as { roots: unknown[]; directory: object; totals: { nodes: number } }
    expect(tree).toMatchObject({ roots: [], detached: [], directory: {}, totals: { nodes: 0 } })
    // The Todo page's `~` session picker walks this tree on every member's Todo page.
    expect(todoSessionCandidates(tree as unknown as SessionTreeWire, new Map())).toEqual([])
    expect(request).not.toHaveBeenCalled()
  })

  it("keeps the query on a tree read, and drops the runs a detail read asks for", async () => {
    await source("/api/work-items/A-1/tree?depth=2", { method: "GET" })
    await source("/api/work-items/A-1?include=runs", { method: "GET" })
    await source("/api/work-items/A-1?include=runs&commentsLimit=5", { method: "GET" })
    expect(calls().map((c) => c.path)).toEqual([
      "/api/member/todos/A-1/tree?depth=2",
      "/api/member/todos/A-1",
      "/api/member/todos/A-1?commentsLimit=5",
    ])
  })

  it("fetches each tree of a batch from the member tree route", async () => {
    request.mockImplementation(async (path: string) => ok({ tree: { root: { id: path } } }))
    const res = await source("/api/work-items/trees?ids=A-1,A-2", { method: "GET" })
    expect(calls().map((c) => c.path).sort()).toEqual(["/api/member/todos/A-1/tree", "/api/member/todos/A-2/tree"])
    expect(Object.keys(((await res.json()) as { trees: object }).trees).sort()).toEqual(["A-1", "A-2"])
  })

  it("turns the status PUT into a member POST that carries only the status", async () => {
    await source("/api/work-items/A-1/status", { method: "PUT", ...json, body: JSON.stringify({ status: "done", note: "x", cascade: true }) })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/status", method: "POST", body: { status: "done" } }])
  })

  it("turns the person PUT into the member person route, and refuses any other verb on it", async () => {
    await source("/api/work-items/A-1/person", { method: "PUT", ...json, body: JSON.stringify({ person: "user:u1" }) })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/person", method: "PUT", body: { person: "user:u1" } }])
    request.mockClear()
    for (const verb of ["GET", "PATCH", "DELETE", "POST"]) {
      const refused = await source("/api/work-items/A-1/person", { method: verb })
      expect([verb, refused.status]).toEqual([verb, 403])
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("passes the version-fenced edit through unchanged", async () => {
    const body = { title: "t", expectedVersion: 4, idempotencyKey: "k" }
    await source("/api/work-items/A-1", { method: "PATCH", ...json, body: JSON.stringify(body) })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1", method: "PATCH", body }])
  })

  it("files a root Todo on the named board and drops the department from the body", async () => {
    await source("/api/work-items", { method: "POST", ...json, body: JSON.stringify({ title: "t", department: "platform" }) })
    expect(calls()).toEqual([{ path: "/api/member/boards/platform/todos", method: "POST", body: { title: "t" } }])
  })

  it("files a sub-task on the parent's board, found from the parent", async () => {
    request.mockImplementation(async (path: string) => (path === "/api/member/todos/A-1" ? ok({ workItem: { department: "platform" } }) : ok({})))
    await source("/api/work-items", { method: "POST", ...json, body: JSON.stringify({ title: "t", parentId: "A-1" }) })
    expect(calls().map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/member/todos/A-1", "POST /api/member/boards/platform/todos"])
    expect(calls()[1].body).toEqual({ title: "t", parentId: "A-1" })
  })

  it("refuses, without a request, everything that is the operator's", async () => {
    const operatorOnly: [string, string][] = [
      ["GET", "/api/work-items/A-1/assign"],
      ["PUT", "/api/work-items/A-1/dispatch"],
      ["PUT", "/api/work-items/A-1/labels"],
      ["POST", "/api/labels"],
      ["POST", "/api/work-items/A-1/archive"],
      ["DELETE", "/api/work-items/A-1/attachments/att_1"],
      ["DELETE", "/api/work-items/A-1"],
      ["GET", "/api/config"],
      ["GET", "/api/sessions"],
      ["POST", "/api/sessions/s1/message"],
      ["GET", "/api/org/employees/x"],
      ["PUT", "/api/config"],
    ]
    for (const [method, path] of operatorOnly) {
      const res = await source(path, { method })
      expect(res.status, `${method} ${path}`).toBe(403)
      expect(((await res.json()) as { error: string }).error).toBe(MEMBER_REFUSAL)
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("builds departments and org from the member's own boards and people", async () => {
    request.mockImplementation(async (path: string) =>
      path === "/api/member/boards" ? ok({ boards: [{ department: "platform", role: "viewer", prefix: "PLT", displayName: "Platform" }] })
        : path === "/api/member/people" ? ok({ people: [], employees: [{ name: "ada", displayName: "Ada", emoji: "🧪", department: "platform" }, { name: "todo-dispatcher", displayName: "Todo Dispatcher", system: true }] })
          : ok({}))
    const departments = (await (await source("/api/departments?includeArchived=true", { method: "GET" })).json()) as { departments: { slug: string; prefix: string }[] }
    expect(departments.departments).toMatchObject([{ slug: "platform", prefix: "PLT" }])
    const org = (await (await source("/api/org", { method: "GET" })).json()) as { employees: { name: string; emoji: string }[]; departments: string[] }
    expect(org.employees).toMatchObject([{ name: "ada", emoji: "🧪", department: "platform" }, { name: "todo-dispatcher", system: true, department: "" }])
    expect(org.employees[0]).not.toHaveProperty("system")
    expect(org.departments).toEqual(["platform"])
  })

  it("builds the org's agents from the member's people, own ones included, by display name and department", async () => {
    request.mockImplementation(async (path: string) =>
      path === "/api/member/boards" ? ok({ boards: [{ department: "me", role: "owner", prefix: "ME", personal: true, private: true }] })
        : path === "/api/member/people" ? ok({ people: [], employees: [{ name: "assistant-ab12", displayName: "Planner Pat", department: "me" }, { name: "mason", displayName: "Mason" }] })
          : ok({}))
    const org = (await (await source("/api/org", { method: "GET" })).json()) as { employees: { name: string; displayName: string; department: string }[] }
    expect(org.employees).toMatchObject([{ name: "assistant-ab12", displayName: "Planner Pat", department: "me" }, { name: "mason", department: "" }])
    expect(calls().some((c) => c.path.startsWith("/api/member/chats"))).toBe(false)
  })

  it("gives a Todo to an agent, or takes it off, on the member's own assign route", async () => {
    await source("/api/work-items/A-1/assign", { method: "POST", ...json, body: JSON.stringify({ assignee: "assistant-ab12" }) })
    await source("/api/work-items/A-1/assign", { method: "POST", ...json, body: JSON.stringify({ assignee: null }) })
    expect(calls()).toEqual([
      { path: "/api/member/todos/A-1/assign", method: "POST", body: { assignee: "assistant-ab12" } },
      { path: "/api/member/todos/A-1/assign", method: "POST", body: { assignee: null } },
    ])
  })

  it("turns the edit lane's clearing of the agent into that same route, and sends no other agent change through the edit", async () => {
    request.mockImplementation(async () => ok({ workItem: { id: "A-1", version: 4 } }))
    await source("/api/work-items/A-1", { method: "PATCH", ...json, body: JSON.stringify({ assignee: null, expectedVersion: 3, idempotencyKey: "k" }) })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/assign", method: "POST", body: { assignee: null } }])
    expect(await (await source("/api/work-items/A-1", { method: "PATCH", ...json, body: JSON.stringify({ assignee: null, expectedVersion: 3, idempotencyKey: "k" }) })).json()).toMatchObject({ replayed: false, workItem: { version: 4 } })
    vi.clearAllMocks()
    request.mockImplementation(async () => ok({}))
    const edited = { title: "t", expectedVersion: 3, idempotencyKey: "k" }
    await source("/api/work-items/A-1", { method: "PATCH", ...json, body: JSON.stringify(edited) })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1", method: "PATCH", body: edited }])
  })

  it("refuses an edit that takes the agent off and changes something else, rather than dropping the rest", async () => {
    const res = await source("/api/work-items/A-1", { method: "PATCH", ...json, body: JSON.stringify({ assignee: null, title: "New", expectedVersion: 3, idempotencyKey: "k" }) })
    expect(res.status).toBe(400)
    expect(request).not.toHaveBeenCalled()
  })

  it("starts the Todo's agent on the member's start route with an empty body, and refuses a start for later", async () => {
    await source("/api/work-items/A-1/dispatch", { method: "POST", ...json, body: "{}" })
    expect(calls()).toEqual([{ path: "/api/member/todos/A-1/start", method: "POST", body: {} }])
    vi.clearAllMocks()
    const later = await source("/api/work-items/A-1/dispatch", { method: "POST", ...json, body: JSON.stringify({ at: "2026-12-20T09:00:00Z" }) })
    expect(later.status).toBe(403)
    expect(request).not.toHaveBeenCalled()
  })

  it("reports a 401 from a member route as the session ending", async () => {
    request.mockImplementation(async () => ok({ error: "no" }, 401))
    await source("/api/work-items/A-1", { method: "GET" })
    expect(lost).toHaveBeenCalledTimes(1)
  })
})

describe("the calendar for a member", () => {
  it("asks the gateway whether the calendar is on, and takes anything else as off", async () => {
    request.mockImplementation(async () => ok({ notesEnabled: false, calendarEnabled: true }))
    expect(await (await source("/api/features")).json()).toMatchObject({ calendarEnabled: true })
    request.mockImplementation(async () => ok({ error: "nope" }, 403))
    expect(await (await source("/api/features")).json()).toMatchObject({ calendarEnabled: false })
  })

  it("forwards the calendar's routes as they are, and the per-Todo ones to the member's", async () => {
    await source("/api/calendar?from=2027-01-04&to=2027-01-10")
    await source("/api/calendar/blocks/b1", { method: "PATCH", body: "{}" })
    await source("/api/work-items/A-1/deadline-fixes", { method: "POST", body: "{}" })
    await source("/api/work-items/A-1/schedule")
    expect(calls().map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/calendar?from=2027-01-04&to=2027-01-10",
      "PATCH /api/calendar/blocks/b1",
      "POST /api/member/todos/A-1/deadline-fixes",
      "GET /api/member/todos/A-1/schedule",
    ])
  })

  it("forwards a member's own Google connection routes, each by name, and nothing else under Google", async () => {
    await source("/api/calendar/google/status")
    await source("/api/calendar/google/start", { method: "POST", body: "{}" })
    await source("/api/calendar/google/finish", { method: "POST", body: "{}" })
    await source("/api/calendar/google", { method: "PATCH", body: "{}" })
    await source("/api/calendar/google/sync", { method: "POST", body: "{}" })
    await source("/api/calendar/google/disconnect", { method: "POST", body: "{}" })
    expect(calls().map((call) => `${call.method} ${call.path}`)).toEqual([
      "GET /api/calendar/google/status", "POST /api/calendar/google/start", "POST /api/calendar/google/finish",
      "PATCH /api/calendar/google", "POST /api/calendar/google/sync", "POST /api/calendar/google/disconnect",
    ])
    request.mockClear()
    for (const [path, init] of [
      ["/api/calendar/google/callback", {}], ["/api/calendar/google/other", { method: "POST", body: "{}" }],
      ["/api/calendar/google", { method: "DELETE" }], ["/api/calendar/google/status", { method: "PUT", body: "{}" }],
    ] as const) {
      expect((await source(path, init)).status, path).toBe(403)
    }
    expect(request).not.toHaveBeenCalled()
  })
})

describe("member request source: decisions", () => {
  it("sends a decision answer to the member answer route with the same body, and nothing else on the decision routes", async () => {
    await source("/api/decisions/dec_0123456789ab/answer", { method: "POST", body: JSON.stringify({ option: 2, surface: "todo" }), ...json })
    expect(calls()).toEqual([{ path: "/api/member/decisions/dec_0123456789ab/answer", method: "POST", body: { option: 2, surface: "todo" } }])
    request.mockClear()
    const read = await source("/api/decisions/dec_0123456789ab", { method: "GET" })
    const ask = await source("/api/decisions", { method: "POST", body: "{}", ...json })
    expect(read.status).toBe(403)
    expect(ask.status).toBe(403)
    expect(calls()).toEqual([])
  })
})
