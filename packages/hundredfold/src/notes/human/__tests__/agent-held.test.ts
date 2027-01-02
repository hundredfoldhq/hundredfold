import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js"
import type { AccessWorld } from "./access-world.js"
import type { Running } from "./in-process.js"

/**
 * T061 (specs/025-notes-canvas, FR-018 and FR-031): the four note tools of a board member's own agent, asked as its tool
 * server asks them, on a real gateway. It reaches what its person reaches of people's notes, and no agent's note at all.
 */

vi.mock("../../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }))

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-agent-held-"))

let w: AccessWorld
const helpers: Running[] = []
let tools: HundredfoldMcpTool[]
let session: string
/** A member's own agent and a chat of it, held to the tools of a chat. */
async function agentOf(name: string, department: string, person: string): Promise<string> {
  await (await import("./access-world.js")).ownAgent(w.h, name, department, person)
  const { createSession } = await import("../../../sessions/registry.js")
  const { holdDecision } = await import("../../../sessions/held/standing.js")
  const grant = (holdDecision(w.h.db, person, "held-chat") as { grant: object }).grant
  return createSession({
    engine: "claude", source: "web", sourceRef: name, sessionKey: name, employee: name, held: grant, people: [person], noteBehind: [person],
  } as never).id
}

/** Notes by whose they are and what the member was given of them. */
const notes = { own: "", edit: "", read: "", open: "", eves: "" }
const FILE = "knowledge/plans.md"

const ask = (cookie: string | undefined, method: string, url: string, body?: unknown) =>
  w.h.request(method, url, { cookie, body, headers: { "sec-fetch-site": "same-origin" } })

/** One tool call, as the held chat's tool server makes it: the answer, or the words of the refusal. */
async function call(name: string, args: Record<string, unknown>, chat = session): Promise<any> {
  const identity = await import("../../../mcp/identity.js")
  const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
  const context = {
    gatewayUrl: w.h.baseUrl, token: GATEWAY_TOKEN, callerSessionId: chat,
    sessionCapability: identity.ensureSessionCapability(chat),
  }
  return tools.find((tool) => tool.name === name)!.handler(args, context).catch((error: Error) => ({ refused: error.message }))
}

const titled = async (cookie: string, title: string): Promise<string> => {
  const made = await ask(cookie, "POST", "/api/human-notes", { title })
  expect(made.status, made.text).toBe(201)
  return made.body.note.id
}

const share = async (cookie: string, id: string, role: "read" | "edit") => {
  const given = await ask(cookie, "PUT", `/api/human-notes/${id}/people/${w.mo.userId}`, { role })
  expect(given.status, given.text).toBe(200)
}

const pathOf = (id: string): string => `people/${id}.md`
const listed = async (query?: string): Promise<string[]> =>
  (await call("list_notes", query === undefined ? {} : { query })).notes.map((note: { title: string }) => note.title).sort()

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  const helper = await import("./in-process.js")
  const events = await import("../events.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db, { changed: (id) => events.tellNoteChanged(w.h.context.emit, id, "updated") }, helpers)
  session = await agentOf("mos-aide", "mo-desk", w.moSlot)
  tools = (await import("../../../mcp/held-chat-tools.js")).buildHeldChatTools()

  const evesId = w.h.db.prepare("SELECT id FROM users WHERE email = ?").pluck().get("eve@example.test") as string
  expect(evesId).toBeTruthy()
  notes.own = await titled(w.mo.cookie, "Mine")
  notes.edit = await titled(w.op.cookie, "Given to edit")
  notes.read = await titled(w.op.cookie, "Given to read")
  notes.open = await titled(w.op.cookie, "Open to agents")
  notes.eves = await titled(w.eve.cookie, "Somebody else's")
  await share(w.op.cookie, notes.edit, "edit")
  await share(w.op.cookie, notes.read, "read")
  fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "knowledge"), { recursive: true })
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, FILE), "# Plans\n\nheron\n")
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

describe("a board member's own agent and notes", () => {
  it("lists its person's notes and those shared with them, and nothing else, however it asks", async () => {
    expect(await listed("people:")).toEqual(["Given to edit", "Given to read", "Mine"])
    // Without `people:` there is nothing: a member has no agent notes, and is not told there are any.
    const plain = await call("list_notes", {})
    expect({ notes: plain.notes, folders: plain.folders }).toEqual({ notes: [], folders: [] })
    expect(plain.hint).toContain('"people:"')
    expect(await listed("heron")).toEqual([])
    expect(await listed("people: Somebody")).toEqual([])
    expect(await listed("people: Open")).toEqual([])
  })

  it("reads what its person may, and answers for the rest as for a note that is not there", async () => {
    for (const id of [notes.own, notes.edit, notes.read]) {
      expect((await call("read_note", { path: pathOf(id) })).note.path).toBe(pathOf(id))
    }
    // The operator's note is open to the company's agents, and this one is not one of them: a member is behind it.
    for (const path of [pathOf(notes.open), pathOf(notes.eves), FILE, "knowledge/none.md"]) {
      const answered = await call("read_note", { path })
      expect(answered.refused, path).toContain(`no such note: ${path}`)
      expect(JSON.stringify(answered)).not.toContain("heron")
    }
  })

  it("changes what its person may edit, and neither a note to be read, another's, nor a file", async () => {
    for (const id of [notes.own, notes.edit]) {
      const { note } = await call("read_note", { path: pathOf(id) })
      const saved = await call("update_note", { path: pathOf(id), expectedRevision: note.revision, append: "From my assistant" })
      expect(saved.note.body).toContain("From my assistant")
    }
    const { note } = await call("read_note", { path: pathOf(notes.read) })
    expect((await call("update_note", { path: pathOf(notes.read), expectedRevision: note.revision, append: "no" })).refused).toContain("403")
    const revision = "0".repeat(64)
    for (const path of [pathOf(notes.open), pathOf(notes.eves), FILE]) {
      expect((await call("update_note", { path, expectedRevision: revision, append: "no" })).refused, path).toContain(`no such note: ${path}`)
    }
    expect(fs.readFileSync(path.join(process.env.HUNDREDFOLD_HOME!, FILE), "utf-8")).toBe("# Plans\n\nheron\n")
  })

  it("makes a person's note for its person, and no file", async () => {
    const files = () => fs.readdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "knowledge"), { recursive: true }).length
    const rows = () => w.h.db.prepare("SELECT COUNT(*) FROM human_notes").pluck().get() as number
    const before = { files: files(), rows: rows() }
    for (const folder of [undefined, "", "product", "people: mine"]) {
      const refused = await call("create_note", { title: "Elsewhere", ...(folder === undefined ? {} : { folder }) })
      expect(refused.refused, String(folder)).toContain('"people:"')
    }
    expect({ files: files(), rows: rows() }).toEqual(before)
    const made = await call("create_note", { title: "Shopping", body: "Oats", folder: "people:" })
    const id = made.note.path.slice("people/".length, -".md".length)
    expect(w.h.db.prepare("SELECT owner FROM human_notes WHERE id = ?").pluck().get(id)).toBe(w.moSlot)
    expect(files()).toBe(before.files)
  })

  it("finds nothing for a second member who is given nothing", async () => {
    const other = await w.h.join("jo@example.test", "collaborator")
    const theirs = await agentOf("jos-aide", "jo-desk", `user:${other.userId}`)
    for (const query of [undefined, "people:", "people: Mine", "people: Given", "heron"]) {
      expect((await call("list_notes", query === undefined ? {} : { query }, theirs)).notes, String(query)).toEqual([])
    }
    for (const path of [...Object.values(notes).map(pathOf), FILE]) {
      expect((await call("read_note", { path }, theirs)).refused, path).toContain(`no such note: ${path}`)
      expect((await call("update_note", { path, expectedRevision: "0".repeat(64), append: "no" }, theirs)).refused, path).toContain(`no such note: ${path}`)
    }
  })

  it("loses a note as its person does", async () => {
    const given = await ask(w.op.cookie, "DELETE", `/api/human-notes/${notes.edit}/people/${w.mo.userId}`)
    expect(given.status, given.text).toBe(200)
    expect(await listed("people:")).not.toContain("Given to edit")
    expect((await call("read_note", { path: pathOf(notes.edit) })).refused).toContain(`no such note: ${pathOf(notes.edit)}`)
  })

  it("is marked with each note it was given, and with none it was not", () => {
    const marked = w.h.db.prepare("SELECT note_id FROM session_note_marks WHERE session_id = ?").pluck().all(session) as string[]
    expect(marked).toEqual(expect.arrayContaining([notes.own, notes.edit, notes.read]))
    expect(marked).not.toContain(notes.open)
    expect(marked).not.toContain(notes.eves)
  })
})

describe("a chat made before Notes", () => {
  it("is refused at the gateway for a note tool its row does not name, should a call of one arrive", async () => {
    const { heldToolNames } = await import("../../../sessions/held/tools.js")
    const old = (await import("../../../sessions/registry.js")).createSession({
      engine: "claude", source: "web", sourceRef: "older", sessionKey: "older", employee: "mos-aide",
      held: { person: w.moSlot, toolset: "held-chat", tools: heldToolNames("held-chat").filter((name) => !name.endsWith("_note") && name !== "list_notes") },
      people: [w.moSlot], noteBehind: [w.moSlot],
    } as never).id
    const path = pathOf(notes.own)
    for (const [name, args] of [["list_notes", { query: "people:" }], ["read_note", { path }], ["create_note", { title: "x", folder: "people:" }],
      ["update_note", { path, expectedRevision: "0".repeat(64), append: "no" }]] as const) {
      const answered = await call(name, args, old)
      expect(answered.refused, name).toContain("404")
      expect(JSON.stringify(answered), name).not.toContain("Mine")
    }
  })
})
