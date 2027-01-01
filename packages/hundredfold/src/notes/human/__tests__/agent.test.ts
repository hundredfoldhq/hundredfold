import fs from "node:fs"
import { MAX_BLOCK_DEPTH } from "../block-depth.js"
import os from "node:os"
import path from "node:path"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js"
import type { ChangeEntry } from "../live-types.js"
import type { AccessWorld } from "./access-world.js"

/**
 * T033 (specs/025-notes-canvas, contracts/agent-notes.md): the agents' note tools and `search_knowledge` on people's notes,
 * called as a chat's tool server calls them, on a real gateway with a temporary home and the notes helper in the test's
 * process.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-agent-notes-"))

let w: AccessWorld
let helper: typeof import("./in-process.js")
let tools: HundredfoldMcpTool[]
let reads = 0
/** What a test has happen while the helper holds a request, to the note, say. */
let atHelper: ((kind: string) => void) | undefined

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  await world.writeEmployee("ops", "alice")
  await world.writeEmployee("ops", "bob")
  helper = await import("./in-process.js")
  const events = await import("../events.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db, {
    sees: (message) => {
      if (message.kind === "read") reads += 1
      atHelper?.(message.kind)
    },
    changed: (id) => events.tellNoteChanged(w.h.context.emit, id, "updated"),
  })
  const note = await import("../../../mcp/note-tools.js")
  const knowledge = await import("../../../mcp/knowledge-tools.js")
  const files = await import("../../../mcp/file-tools.js")
  tools = [...note.buildNoteTools(), ...knowledge.buildKnowledgeTools(), ...files.buildFileTools()]
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

let made = 0

/** A chat of an agent that a person started: one that acts for the operator, or one with nobody behind it. */
async function chat(acts: "for the operator" | "for nobody", employee = "alice"): Promise<string> {
  const { createSession } = await import("../../../sessions/registry.js")
  const { recordRequester } = await import("../../../calendar/privacy/requesters.js")
  const { NOTE_NOBODY } = await import("../../../calendar/privacy/session-people.js")
  const owner = acts === "for the operator"
  const ref = `web:agent-notes-${++made}`
  const { id } = createSession({
    engine: "claude", source: "web", sourceRef: ref, sessionKey: ref, employee,
    people: [owner ? "@operator" : "nobody"], noteBehind: (owner ? ["@operator"] : NOTE_NOBODY) as never,
  } as never)
  if (owner) recordRequester(w.h.db, id, { person: "@operator", source: "connector", scopeBoard: null })
  return id
}

/** One tool call, as the chat's tool server makes it: the answer, or the words of the refusal. */
async function call(sessionId: string, name: string, args: Record<string, unknown>): Promise<any> {
  const identity = await import("../../../mcp/identity.js")
  const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
  const { runWithPrivateNotice } = await import("../../../mcp/private-notice.js")
  const context = {
    gatewayUrl: w.h.baseUrl, token: GATEWAY_TOKEN, callerSessionId: sessionId,
    sessionCapability: identity.ensureSessionCapability(sessionId),
  }
  const tool = tools.find((one) => one.name === name)!
  return runWithPrivateNotice(tool, args, context).catch((error: Error) => ({ refused: error.message }))
}

/** A note of the operator's, made as the app makes one and filled as an agent would. */
async function operatorNote(title: string, body: string, opts: { open?: boolean } = {}): Promise<string> {
  const { addNote } = await import("../note-rows.js")
  const { startOfNote } = await import("../live.js")
  const id = addNote(w.h.db, { owner: "@operator", title, folder: "" })
  const held = w.h.context.humanNotes!.open(id)
  const by = { person: "@operator" }
  await held.write(by, startOfNote(id, title), () => true, "made")
  const { appendToNote } = await import("../markdown/index.js")
  await held.write(by, helper.writing((doc) => ({ result: appendToNote(doc, body, { fileAddress: String }) })), () => true)
  await held.recordFiles(by)
  held.release()
  w.h.db.prepare("UPDATE human_notes SET open_to_company = ? WHERE id = ?").run(opts.open ? 1 : 0, id)
  return id
}

/** Somebody types in the note: a change made to its document while an agent holds an older text. */
async function type(id: string, work: (doc: Y.Doc) => void): Promise<void> {
  const held = w.h.context.humanNotes!.open(id)
  await held.write({ person: "@operator" }, helper.writing((doc) => ({ result: work(doc) })), () => true)
  await held.recordFiles({ person: "@operator" })
  held.release()
}

const add = (id: string, markdown: string) => type(id, (doc) => { appending!(doc, markdown, { fileAddress: String }) })
let appending: typeof import("../markdown/index.js").appendToNote | undefined
beforeAll(async () => { appending = (await import("../markdown/index.js")).appendToNote })

const pathOf = (id: string): string => `people/${id}.md`
const marksOf = (sessionId: string): string[] =>
  w.h.db.prepare("SELECT note_id FROM session_note_marks WHERE session_id = ? ORDER BY note_id").pluck().all(sessionId) as string[]
const MISSING = "people/n999999999999999.md"
const read = (sessionId: string, id: string) => call(sessionId, "read_note", { path: pathOf(id) })

describe("reading a person's note", () => {
  it("answers with its Markdown, revision and the notice, and marks the chat", async () => {
    const id = await operatorNote("Launch", "Ask three customers first")
    const owner = await chat("for the operator")

    const got = await read(owner, id)

    expect(got.note).toMatchObject({ path: pathOf(id), title: "Launch", body: expect.stringContaining("Ask three customers first") })
    expect(got.note.revision).toMatch(/^[a-f0-9]{64}$/)
    expect(got.note).not.toHaveProperty("locked")
    expect(got.privateNotice).toMatch(/^PRIVATE NOTE:/)
    expect(Object.keys(got)[0]).toBe("privateNotice")
    expect(marksOf(owner)).toEqual([id])
    expect(w.h.db.prepare("SELECT revision FROM human_note_reads WHERE note_id = ?").pluck().all(id)).toEqual([got.note.revision])
  })

  it("answers a note the chat may not read as one that is not there, and neither opens nor marks anything", async () => {
    const id = await operatorNote("Closed", "Nobody else")
    const stranger = await chat("for nobody")
    const before = reads

    const closed = await read(stranger, id)
    const absent = await call(stranger, "read_note", { path: MISSING })

    expect(closed.refused.replaceAll(id, "X")).toBe(absent.refused.replaceAll("n999999999999999", "X"))
    expect(closed.refused).toContain("(404): no such note: people/")
    expect(reads).toBe(before)
    expect(marksOf(stranger)).toEqual([])
  })

  it("says that a note is locked", async () => {
    const id = await operatorNote("Locked", "Fixed words")
    w.h.db.prepare("UPDATE human_notes SET locked = 1 WHERE id = ?").run(id)

    expect((await read(await chat("for the operator"), id)).note.locked).toBe(true)
  })

  it("opens nothing an agent sends as a path", async () => {
    const owner = await chat("for the operator")
    for (const address of ["people/../config.yaml", "people/n999999999999999.md/x", "people/short.md", "people//etc/passwd.md"]) {
      expect((await call(owner, "read_note", { path: address })).refused).toMatch(/safe relative Markdown path/)
    }
  })
})

describe("changing a person's note", () => {
  const save = (sessionId: string, id: string, revision: string, change: Record<string, unknown>) =>
    call(sessionId, "update_note", { path: pathOf(id), expectedRevision: revision, ...change })

  it("merges what the agent changed with what somebody typed since it read, and marks the chat", async () => {
    const id = await operatorNote("Plan", "Price stays\n\nShip on Tuesday")
    const owner = await chat("for the operator")
    const was = (await read(owner, id)).note
    await add(id, "Typed meanwhile")

    const saved = await save(owner, id, was.revision, { body: was.body.replace("Tuesday", "Friday") })

    expect(saved.note.body).toContain("Ship on Friday")
    expect(saved.note.body).toContain("Typed meanwhile")
    expect(saved.note.body).toContain("Price stays")
    expect(saved.note.revision).not.toBe(was.revision)
    expect(saved.privateNotice).toMatch(/^PRIVATE NOTE:/)
    expect(marksOf(owner)).toEqual([id])
  })

  it("keeps both of two agents' changes, and a save sent twice adds nothing", async () => {
    const id = await operatorNote("Two", "One\n\nTwo")
    const first = await chat("for the operator")
    const second = await chat("for the operator", "bob")
    const a = (await read(first, id)).note
    const b = (await read(second, id)).note
    const withA = `${a.body.trimEnd()}\n\nFrom the first agent`

    await save(first, id, a.revision, { body: withA })
    await save(second, id, b.revision, { body: b.body.replace("One", "One, changed") })
    const again = await save(first, id, a.revision, { body: withA })

    expect(again.note.body.match(/From the first agent/g)).toHaveLength(1)
    expect(again.note.body).toContain("One, changed")
  })

  it("makes a save once when it is sent again while the first is still being made", async () => {
    const id = await operatorNote("Resent", "Start")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note

    await Promise.all([save(owner, id, revision, { append: "Once" }), save(owner, id, revision, { append: "Once" })])

    expect((await read(owner, id)).note.body.match(/Once/g)).toHaveLength(1)
  })

  it("lets a refused save be sent again, and another chat make the same change", async () => {
    const id = await operatorNote("Refused", "Start")
    const first = await chat("for the operator")
    const second = await chat("for the operator", "bob")
    const { revision } = (await read(first, id)).note
    await save(first, id, revision, { append: "```canvas\nnonsense\n```" })

    expect((await save(first, id, revision, { append: "```canvas\nnonsense\n```" })).refused).toMatch(/\(400\)/)
    await save(first, id, revision, { append: "Done" })
    expect((await save(second, id, revision, { append: "Done" })).note.body.match(/Done/g)).toHaveLength(2)
  })

  it("appends to the page", async () => {
    const id = await operatorNote("Log", "Monday")
    const owner = await chat("for the operator")
    const was = (await read(owner, id)).note

    const saved = await save(owner, id, was.revision, { append: "Tuesday", title: "Log of the week" })

    expect(saved.note.body).toMatch(/Monday[\s\S]*Tuesday/)
    expect(saved.note.title).toBe("Log of the week")
  })

  it("refuses a revision it does not hold, and changes nothing", async () => {
    const id = await operatorNote("Stale", "Kept")
    const owner = await chat("for the operator")

    const refused = await save(owner, id, "0".repeat(64), { body: "Gone" })

    expect(refused.refused).toMatch(/\(409\).*read the note again/)
    expect((await read(owner, id)).note.body).toContain("Kept")
  })

  it("refuses a locked note and a stopped agent in their own words", async () => {
    const locked = await operatorNote("Lock", "Stays")
    const stopped = await operatorNote("Stop", "Stays")
    const owner = await chat("for the operator")
    const a = (await read(owner, locked)).note
    const b = (await read(owner, stopped)).note
    w.h.db.prepare("UPDATE human_notes SET locked = 1 WHERE id = ?").run(locked)
    w.h.db.prepare(`INSERT INTO human_note_stops (note_id, employee, "by", at) VALUES (?, 'alice', '@operator', 'now')`).run(stopped)

    expect((await save(owner, locked, a.revision, { append: "x" })).refused).toMatch(/\(403\): its owner has locked this note/)
    expect((await save(owner, stopped, b.revision, { append: "x" })).refused).toMatch(/\(403\): you have been stopped in this note/)
    expect((await read(owner, stopped)).note.body).not.toContain("x")
  })

  it("answers a save to a note the chat may not read as one to a note that is not there", async () => {
    const id = await operatorNote("Hidden", "Words")
    const stranger = await chat("for nobody")
    const revision = (await read(await chat("for the operator"), id)).note.revision

    const closed = await save(stranger, id, revision, { append: "x" })
    const absent = await call(stranger, "update_note", { path: MISSING, expectedRevision: revision, append: "x" })

    expect(closed.refused.replaceAll(id, "X")).toBe(absent.refused.replaceAll("n999999999999999", "X"))
    expect(closed.refused).toContain("no such note")
  })

  it("refuses a canvas line it cannot read with its number, and changes nothing", async () => {
    const id = await operatorNote("Cards", "Page words")
    const owner = await chat("for the operator")
    const was = (await read(owner, id)).note

    const refused = await save(owner, id, was.revision, { body: `${was.body.trimEnd()} and more\n\n\`\`\`canvas\ncard a: One\nnonsense\n\`\`\``, title: "Renamed" })

    expect(refused.refused).toMatch(/\(400\).*line/i)
    const after = (await read(owner, id)).note
    expect(after).toMatchObject({ revision: was.revision, title: "Cards" })
  })

  it("holds one agent to thirty saves a minute on one note", async () => {
    const id = await operatorNote("Busy", "Start")
    const other = await operatorNote("Quiet", "Start")
    const owner = await chat("for the operator")
    let revision = (await read(owner, id)).note.revision
    for (let n = 0; n < 30; n++) revision = (await save(owner, id, revision, { append: `line ${n}` })).note.revision

    expect((await save(owner, id, revision, { append: "one more" })).refused).toMatch(/\(HTTP 429\).*Try again in \d+ seconds/)
    const elsewhere = (await read(owner, other)).note.revision
    expect((await save(owner, other, elsewhere, { append: "fine" })).note.body).toContain("fine")
  })
})

describe("making a person's note", () => {
  const create = (sessionId: string, title: string, body?: string) =>
    call(sessionId, "create_note", { title, ...(body === undefined ? {} : { body }), folder: "people:" })

  it("makes one for the person the chat acts for, and marks the chat", async () => {
    const owner = await chat("for the operator")

    const got = await create(owner, "Offsite", "# Offsite\n\n- book the room")

    const id = /^people\/(.{16})\.md$/.exec(got.note.path)![1]!
    expect(got.note.body).toContain("- book the room")
    expect(got.note.body).not.toContain("# Offsite")
    expect(got.privateNotice).toMatch(/^PRIVATE NOTE:/)
    expect(marksOf(owner)).toEqual([id])
    expect(w.h.db.prepare("SELECT owner, title FROM human_notes WHERE id = ?").get(id)).toEqual({ owner: "@operator", title: "Offsite" })
    expect((await call(owner, "update_note", { path: got.note.path, expectedRevision: got.note.revision, append: "- lunch" })).note.body).toContain("lunch")
  })

  it("is refused to a chat that acts for nobody, and leaves nothing behind", async () => {
    const count = () => w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()
    const before = count()

    const refused = await create(await chat("for nobody"), "Nobody's")

    expect(refused.refused).toContain("This chat acts for nobody, so it cannot make a person's note. Every owner and agent can read an agent note.")
    expect(count()).toBe(before)
  })

  it("leaves nothing behind when a canvas line cannot be read", async () => {
    const count = () => w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()
    const before = count()
    const owner = await chat("for the operator")

    expect((await create(owner, "Bad", "```canvas\nnonsense\n```")).refused).toMatch(/\(400\)/)
    expect(count()).toBe(before)
    expect(marksOf(owner)).toEqual([])
  })

  it("makes an agent note without that folder, as before", async () => {
    const got = await call(await chat("for the operator"), "create_note", { title: "Agent fact" })

    expect(got.note.path).toBe("knowledge/agent-fact.md")
  })
})

describe("finding people's notes", () => {
  const FIXED = `People's own notes are left out. Start the query with "people:" to list the ones you may read.`

  it("leaves them out of every other list and search, with the fixed line, and marks nothing", async () => {
    await operatorNote("Findable zebra", "zebra words", { open: true })
    const owner = await chat("for the operator")

    const plain = await call(owner, "list_notes", {})
    const queried = await call(owner, "list_notes", { query: "zebra" })
    const searched = await call(owner, "search_knowledge", { query: "zebra" })

    for (const got of [plain, queried, searched]) expect(got.hint.endsWith(FIXED)).toBe(true)
    expect(JSON.stringify([queried.notes, searched.results])).not.toContain("people/")
    expect(marksOf(owner)).toEqual([])
  })

  it("lists those that match, and marks the chat with those alone", async () => {
    const launch = await operatorNote("Launch heron", "the heron launches", { open: true })
    const closed = await operatorNote("Private heron", "heron secrets")
    await operatorNote("Other", "nothing of it", { open: true })
    const owner = await chat("for the operator")
    const stranger = await chat("for nobody")

    const mine = await call(owner, "list_notes", { query: "people: heron" })
    const theirs = await call(stranger, "list_notes", { query: "people: heron" })

    expect(mine.notes.map((one: any) => one.path).sort()).toEqual([pathOf(launch), pathOf(closed)].sort())
    expect(theirs.notes.map((one: any) => one.path)).toEqual([pathOf(launch)])
    expect(mine.privateNotice).toMatch(/^PRIVATE NOTE:/)
    expect(mine.hint).not.toContain(FIXED)
    expect(marksOf(owner)).toEqual([launch, closed].sort())
    expect(marksOf(stranger)).toEqual([launch])
    const all = await call(stranger, "list_notes", { query: "people:" })
    expect(all.notes.map((one: any) => one.path)).not.toContain(pathOf(closed))
  })

  it("searches them with snippets, and says nothing of what was held back", async () => {
    const open = await operatorNote("Otter plan", "an otter swims here", { open: true })
    await operatorNote("Otter diary", "otter hidden")
    const stranger = await chat("for nobody")

    const got = await call(stranger, "search_knowledge", { query: "people: otter" })
    const none = await call(await chat("for nobody"), "search_knowledge", { query: "people: diary" })
    const never = await call(await chat("for nobody"), "search_knowledge", { query: "people: xylophone" })

    expect(got.results).toEqual([expect.objectContaining({ path: pathOf(open), title: "Otter plan", snippet: expect.stringContaining("«") })])
    expect(got.hint).toBe("Next: read_note { path }.")
    expect({ ...none, query: "" }).toEqual({ ...never, query: "" })
    expect(marksOf(stranger)).toEqual([open])
  })

  it("answers a query of punctuation alone with nothing", async () => {
    const owner = await chat("for the operator")

    expect((await call(owner, "list_notes", { query: `people: "*` })).notes).toEqual([])
    expect((await call(owner, "search_knowledge", { query: "people: ( -" })).results).toEqual([])
  })
})

describe("a file that an agent reads", () => {
  /** A file a chat publishes, by the managed path another reads it at. */
  async function fileOf(sessionId: string, name: string): Promise<string> {
    const local = path.join(process.env.HUNDREDFOLD_HOME!, "tmp", name)
    fs.mkdirSync(path.dirname(local), { recursive: true })
    fs.writeFileSync(local, `words of ${name}`)
    const published = await call(sessionId, "publish_attachment", { path: local })
    expect(published).not.toHaveProperty("refused")
    const { getFile } = await import("../../../sessions/file-registry.js")
    const stored = w.h.db.prepare("SELECT id FROM files WHERE filename = ?").pluck().get(name) as string
    return path.relative(process.env.HUNDREDFOLD_HOME!, getFile(stored)!.path!)
  }

  it("says so where the chat it is from has read a note, or a private board, and not from an open chat", async () => {
    const id = await operatorNote("Filed", "kept words")
    const read1 = await chat("for the operator")
    await read(read1, id)
    const marked = await fileOf(read1, "from-note.txt")
    const onBoard = await chat("for the operator")
    const { recordMarks } = await import("../../../calendar/privacy/marks.js")
    recordMarks(w.h.db, onBoard, ["olive-desk"])
    const boarded = await fileOf(onBoard, "from-board.txt")
    const open = await fileOf(await chat("for the operator"), "from-open.txt")

    const reader = await chat("for the operator")
    const fromNote = await call(reader, "read_file", { path: marked })
    expect(fromNote.privateNotice).toContain("PRIVATE NOTE")
    expect(fromNote.content).toBe("words of from-note.txt")
    expect((await call(await chat("for the operator"), "read_file", { path: boarded })).privateNotice).toContain('PRIVATE BOARD "olive-desk"')
    expect(await call(await chat("for the operator"), "read_file", { path: open })).not.toHaveProperty("privateNotice")

    // A chat that may not read it is told nothing of what it carries: the answer is that of a file that is not there.
    const shut = await call(await chat("for nobody"), "read_file", { path: marked })
    expect(shut.refused).toContain("(404)")
    expect(shut.refused).not.toContain("PRIVATE")
  })
})

describe("the limits and the edges", () => {
  /** A request made as the chat's tool server makes it, for what the tools themselves would not send. */
  async function asChat(sessionId: string, method: string, url: string, body: unknown): Promise<{ status: number; body: any }> {
    const identity = await import("../../../mcp/identity.js")
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
    const res = await fetch(`${w.h.baseUrl}${url}`, {
      method, body: JSON.stringify(body),
      headers: {
        authorization: `Bearer ${GATEWAY_TOKEN}`, "content-type": "application/json",
        [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: sessionId,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
      },
    })
    return { status: res.status, body: await res.json() }
  }

  it("refuses a title that is too long or not one line, whoever sends it, and changes nothing", async () => {
    const id = await operatorNote("Titled", "Kept")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note
    const notes = () => w.h.db.prepare("SELECT COUNT(*) FROM human_notes").pluck().get() as number
    const before = notes()

    for (const title of ["x".repeat(241), "two\nlines", "two\u2028lines", "   "]) {
      expect((await asChat(owner, "POST", "/api/notes", { title, folder: "people:" })).status, JSON.stringify(title)).toBe(400)
      const saved = await asChat(owner, "PUT", "/api/notes", { path: pathOf(id), expectedRevision: revision, title, body: "Replaced" })
      expect(saved.status, JSON.stringify(title)).toBe(400)
    }

    expect(notes()).toBe(before)
    expect((await read(owner, id)).note).toMatchObject({ title: "Titled", body: expect.stringContaining("Kept"), revision })
    expect((await asChat(owner, "POST", "/api/notes", { title: "x".repeat(240), folder: "people:" })).status).toBe(201)
  })

  it("tells the pages of a note an agent made or changed", async () => {
    const owner = await chat("for the operator")
    const emit = w.h.context.emit
    const told: Array<{ id: string; action: string }> = []
    const heard = (event: string, payload: unknown): void => {
      if (event === "human-notes:changed") told.push(payload as { id: string; action: string })
      ;(emit as (event: string, payload: unknown) => void)(event, payload)
    }
    w.h.context.emit = heard as typeof emit
    try {
      const made = (await call(owner, "create_note", { title: "Told", folder: "people:" })).note
      const id = made.path.slice("people/".length, -".md".length)
      expect(told).toContainEqual({ id, action: "made" })
      told.length = 0
      await call(owner, "update_note", { path: made.path, expectedRevision: made.revision, append: "More" })
      expect(told).toContainEqual({ id, action: "updated" })
    } finally {
      w.h.context.emit = emit
    }
  })

  it("answers a deleted note as one that is not there, to a chat that had read it", async () => {
    const id = await operatorNote("Doomed", "zqdoomed")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note
    w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), id)

    expect((await read(owner, id)).refused).toContain("(404): no such note")
    expect((await call(owner, "update_note", { path: pathOf(id), expectedRevision: revision, append: "x" })).refused).toContain("(404): no such note")
    expect((await call(owner, "list_notes", { query: "people: zqdoomed" })).notes).toEqual([])
  })

  it("holds a text for seven days and the newest fifty of a note, and no longer", async () => {
    const { keepRead, heldRead, READS_KEPT_EACH, READS_KEPT_MS } = await import("../agent-reads.js")
    const id = await operatorNote("Held", "Words")
    const of = (revision: string) => ({ revision, markdown: "Words" }) as never
    const count = () => w.h.db.prepare("SELECT COUNT(*) FROM human_note_reads WHERE note_id = ?").pluck().get(id) as number

    for (let n = 0; n <= READS_KEPT_EACH; n++) keepRead(w.h.db, id, { sessionId: "s", read: of(`r${n}`) })
    expect(count()).toBe(READS_KEPT_EACH)
    expect(heldRead(w.h.db, id, "r0")).toBeUndefined()
    expect(heldRead(w.h.db, id, "r1")).toBeDefined()

    // A note with far fewer than fifty, so that only its age can drop one.
    const other = await operatorNote("Aged", "Words")
    keepRead(w.h.db, other, { sessionId: "s", read: of("old") })
    const old = new Date(Date.now() - READS_KEPT_MS - 1000).toISOString()
    w.h.db.prepare("UPDATE human_note_reads SET at = ? WHERE note_id = ? AND revision = 'old'").run(old, other)
    expect(heldRead(w.h.db, other, "old")).toBeUndefined()
    keepRead(w.h.db, other, { sessionId: "s", read: of("newest") })
    expect(w.h.db.prepare("SELECT revision FROM human_note_reads WHERE note_id = ?").pluck().all(other)).toEqual(["newest"])
  })

  it("says nothing of people's notes while Notes is off", async () => {
    const id = await operatorNote("Switched", "zqswitched")
    const owner = await chat("for the operator")
    const config = w.h.context.getConfig
    w.h.context.getConfig = () => ({ ...config(), gateway: { ...config().gateway, notesEnabled: false } })
    try {
      const got = await call(owner, "search_knowledge", { query: "people: zqswitched" })
      expect(JSON.stringify(got)).not.toContain(id)
      expect(got).not.toHaveProperty("privateNotice")
      expect((await call(owner, "search_knowledge", { query: "zqswitched" })).hint ?? "").not.toContain("people:")
      expect(marksOf(owner)).toEqual([])
    } finally {
      w.h.context.getConfig = config
    }
  })

  // Last: it leaves more notes behind than a search shows.
  it("shows a search twenty notes at most, with words or without", async () => {
    const { addNote } = await import("../note-rows.js")
    for (let n = 0; n < 22; n++) {
      const id = addNote(w.h.db, { owner: "@operator", title: `Many ${n}`, folder: "" })
      const row = w.h.db.prepare("SELECT num FROM human_notes WHERE id = ?").pluck().get(id) as number
      w.h.db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, 'zqmany')").run(row, `Many ${n}`)
    }
    const owner = await chat("for the operator")

    expect((await call(owner, "search_knowledge", { query: "people: zqmany" })).results).toHaveLength(20)
    expect((await call(owner, "search_knowledge", { query: "people:" })).results).toHaveLength(20)
    expect((await call(owner, "list_notes", { query: "people: zqmany" })).notes).toHaveLength(22)
  })
})

/* ── Appended to agent.test.ts once the history is in the branch ─────────────── */

describe("what an agent saves, in the note's history", () => {
  /** Types at the end of the block that holds these words, as somebody at the page does. */
  const typeInto = (id: string, words: string, more: string) => type(id, (doc) => {
    for (const block of doc.getMap<Y.Map<unknown>>("blocks").values()) {
      const text = block.get("prop:text")
      if (text instanceof Y.Text && text.toString().includes(words)) text.insert(text.length, more)
    }
  })

  it("is one change with the agent's name, and undoing it leaves what a person typed meanwhile", async () => {
    const { FROM_THE_START } = await import("../access.js")
    const id = await operatorNote("History", "Price stays\n\nShip on Tuesday")
    const owner = await chat("for the operator")
    const was = (await read(owner, id)).note
    await add(id, "Typed before the save")
    const note = w.h.context.humanNotes!.open(id)
    const may = () => true
    const before = new Set(note.changes(may, FROM_THE_START)!.map((one: ChangeEntry) => one.id))

    // A reworded line, a line of another kind, a new line and a new title, in one save.
    const saved = await call(owner, "update_note", {
      path: pathOf(id), expectedRevision: was.revision, title: "History, moved",
      body: `## ${was.body.replace("Tuesday", "Friday").trimEnd()}\n\nAdded by the agent`,
    })
    expect(saved).not.toHaveProperty("refused")
    await typeInto(id, "Price stays", " for now")
    await add(id, "Typed after the save")

    const since = note.changes(may, FROM_THE_START)!.filter((one: ChangeEntry) => !before.has(one.id))
    const mine = since.filter((one: ChangeEntry) => one.sessionId === owner)
    expect(mine).toMatchObject([{ by: "alice", kind: "edit", undoable: true, endedAt: expect.any(String) }])

    await note.undo(mine[0]!.id, { person: "@operator" }, may, FROM_THE_START)
    note.release()

    const now = (await read(owner, id)).note
    expect(now.title).toBe("History")
    expect(now.body).toContain("Ship on Tuesday")
    expect(now.body).not.toContain("Added by the agent")
    expect(now.body).not.toContain("## ")
    for (const typed of ["Typed before the save", " for now", "Typed after the save"]) expect(now.body).toContain(typed)
    expect(now.body).toContain("Price stays")
  })

  it("is listed as the note's first content where the agent made it", async () => {
    const { FROM_THE_START } = await import("../access.js")
    const owner = await chat("for the operator")
    const made = (await call(owner, "create_note", { title: "Made", body: "First words", folder: "people:" })).note
    const note = w.h.context.humanNotes!.open(made.path.slice("people/".length, -".md".length))
    expect(note.changes(() => true, FROM_THE_START)).toMatchObject([{ by: "alice", sessionId: owner, kind: "made" }])
    note.release()
  })
})

describe("a save that meets something else", () => {
  const save = (sessionId: string, id: string, revision: string, change: Record<string, unknown>) =>
    call(sessionId, "update_note", { path: pathOf(id), expectedRevision: revision, ...change })
  const rename = (id: string, title: string) => type(id, (doc) => {
    for (const block of doc.getMap<Y.Map<unknown>>("blocks").values()) {
      if (block.get("sys:flavour") !== "affine:page") continue
      const held = block.get("prop:title") as Y.Text
      doc.transact(() => { held.delete(0, held.length); held.insert(0, title) })
    }
  })
  /** Takes the line that says this off the page, as somebody at the page does. */
  const remove = (id: string, words: string) => type(id, (doc) => {
    const blocks = doc.getMap<Y.Map<unknown>>("blocks")
    const gone = [...blocks].find(([, block]) => String(block.get("prop:text") ?? "") === words)![0]
    for (const block of blocks.values()) {
      const children = block.get("sys:children") as Y.Array<string>
      const at = children.toArray().indexOf(gone)
      if (at >= 0) children.delete(at, 1)
    }
    blocks.delete(gone)
  })

  it("leaves a rename made since the read, however many chats were given the text since", async () => {
    const id = await operatorNote("Plan", "Words")
    const first = await chat("for the operator")
    const was = (await read(first, id)).note
    await rename(id, "Launch plan")
    expect((await read(await chat("for the operator", "bob"), id)).note.revision).toBe(was.revision)

    const saved = await save(first, id, was.revision, { title: "Plan", body: "Other words" })

    expect(saved.note).toMatchObject({ title: "Launch plan", body: "Other words" })
  })

  it("refuses a new title over one somebody else has given since, and writes nothing", async () => {
    const id = await operatorNote("Plan", "Words")
    const owner = await chat("for the operator")
    const was = (await read(owner, id)).note
    await rename(id, "Theirs")

    const refused = await save(owner, id, was.revision, { title: "Mine", body: "Other words" })

    expect(refused.refused).toMatch(/\(409\).*renamed this note/)
    const now = (await read(owner, id)).note
    expect(now).toMatchObject({ title: "Theirs", body: "Words" })
    expect((await save(owner, id, now.revision, { title: "Mine" })).note.title).toBe("Mine")
  })

  it("answers a save sent again while the first is being made as the first is answered, and records only one that was made", async () => {
    const id = await operatorNote("Waiting", "Start")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note
    const real = w.h.context.humanNotes!
    let entered!: () => void
    let fail!: () => void
    const inside = new Promise<void>((resolve) => { entered = resolve })
    const held = new Promise<void>((resolve) => { fail = resolve })
    // The first save is taken into the note and held there, and then comes to nothing.
    let writes = 0
    w.h.context.humanNotes = {
      ...real, open: (noteId: string) => Object.assign(real.open(noteId), {
        write: async () => { writes += 1; entered(); await held; return { refused: "busy" as const } },
      }),
    }
    try {
      const first = save(owner, id, revision, { append: "Once" })
      await inside
      const again = save(owner, id, revision, { append: "Once" })
      await new Promise((resolve) => setTimeout(resolve, 500))
      fail()
      expect((await first).refused).toContain("HTTP 503")
      expect((await again).refused).toContain("HTTP 503")
      // The one sent again made no attempt of its own.
      expect(writes).toBe(1)
    } finally {
      w.h.context.humanNotes = real
    }
    expect((await save(owner, id, revision, { append: "Once" })).note.body.match(/Once/g)).toHaveLength(1)
  })

  it("keeps a chat's saves on record when another chat is given the text, and forgets them when it reads the text again", async () => {
    const id = await operatorNote("Record", "Start")
    const first = await chat("for the operator")
    const second = await chat("for the operator", "bob")
    const { revision } = (await read(first, id)).note
    await save(first, id, revision, { append: "Once" })
    await remove(id, "Once")
    // The text is what it was, and another chat is given it.
    expect((await read(second, id)).note.revision).toBe(revision)

    expect((await save(first, id, revision, { append: "Once" })).note.body).not.toContain("Once")
    expect((await save(first, id, revision, { append: "Once" })).note.body).not.toContain("Once")

    expect((await read(first, id)).note.revision).toBe(revision)
    expect((await save(first, id, revision, { append: "Once" })).note.body).toContain("Once")
  })

  it.each([
    ["a lock", /\(403\): its owner has locked this note/, "UPDATE human_notes SET locked = 1 WHERE id = ?"],
    ["a stop", /\(403\): you have been stopped in this note/,
      `INSERT INTO human_note_stops (note_id, employee, "by", at) VALUES (?, 'alice', '@operator', 'now')`],
    ["a delete", /\(404\): no such note/, "UPDATE human_notes SET deleted_at = 'now' WHERE id = ?"],
  ])("writes nothing where %s lands while the save is at the helper", async (_what, refusal, change) => {
    const { markdownOfNote } = await import("../live.js")
    const id = await operatorNote("Landing", "Stays")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note
    let landed = 0
    atHelper = (kind) => { if (kind === "save" && !landed++) w.h.db.prepare(change).run(id) }
    try {
      expect((await save(owner, id, revision, { append: "Written" })).refused).toMatch(refusal)
    } finally {
      atHelper = undefined
    }
    expect(landed).toBe(1)
    const note = w.h.context.humanNotes!.open(id)
    expect(await note.read({ person: "@operator" }, markdownOfNote(id), () => true)).toEqual({ result: { markdown: "Stays", apps: [] } })
    note.release()
  })

  it("says nothing of a note that the chat lost between its save being made and answered", async () => {
    const id = await operatorNote("Gone", "zqsecret")
    const owner = await chat("for the operator")
    const { revision } = (await read(owner, id)).note
    const emit = w.h.context.emit
    const heard = (event: string, payload: unknown): void => {
      if (event === "human-notes:changed") w.h.db.prepare("UPDATE human_notes SET deleted_at = 'now' WHERE id = ?").run(id)
      ;(emit as (event: string, payload: unknown) => void)(event, payload)
    }
    w.h.context.emit = heard as typeof emit
    try {
      const answer = await save(owner, id, revision, { append: "More" })
      expect(answer.refused).toContain("(404): no such note")
      expect(JSON.stringify(answer)).not.toContain("zqsecret")
    } finally {
      w.h.context.emit = emit
    }
  })

  it("drops every note's texts past seven days, whether or not anybody reads the note again", async () => {
    const { sweepReads, READS_KEPT_MS } = await import("../agent-reads.js")
    const id = await operatorNote("Swept", "Words")
    await read(await chat("for the operator"), id)
    const held = () => w.h.db.prepare("SELECT COUNT(*) FROM human_note_reads WHERE note_id = ?").pluck().get(id)
    sweepReads(w.h.db)
    expect(held()).toBe(1)
    w.h.db.prepare("UPDATE human_note_reads SET at = ? WHERE note_id = ?").run(new Date(Date.now() - READS_KEPT_MS - 1000).toISOString(), id)
    sweepReads(w.h.db)
    expect(held()).toBe(0)
  })
})

describe("how much one save may add", () => {
  const save = (sessionId: string, path: string, revision: string, change: Record<string, unknown>) =>
    call(sessionId, "update_note", { path, expectedRevision: revision, ...change })
  const lines = (n: number, word = "item") => Array.from({ length: n }, (_, i) => `- ${word} ${i}`).join("\n")
  /** A chat of an agent of its own: a minute of the helper's time is counted for each, and these tests spend much of it. */
  let agents = 0
  const heavy = async () => {
    const employee = `heavy-${++agents}`
    await (await import("./access-world.js")).writeEmployee("ops", employee)
    return chat("for the operator", employee)
  }
  const REFUSED = /\(413 too large\).*Do not send the same again.*at most 2000 lines, or 5000 table cells, or 200 cards.*10000 formatting marks.*100 KB/

  it("takes 2,000 new lines or 100 KB, and refuses more in words that say to send it in parts", async () => {
    const owner = await chat("for the operator")
    const made = (body: string) => call(owner, "create_note", { title: "Big", body, folder: "people:" })
    const notes = () => w.h.db.prepare("SELECT COUNT(*) FROM human_notes").pluck().get() as number
    const before = notes()

    expect((await made(lines(2001))).refused).toMatch(REFUSED)
    expect((await made("x".repeat(101 * 1024))).refused).toMatch(REFUSED)
    const row = `|${" c |".repeat(50)}`
    expect((await made([row, `|${" --- |".repeat(50)}`, ...Array.from({ length: 100 }, () => row)].join("\n"))).refused).toMatch(REFUSED)
    // A table may be written with no pipe before its first cell or after its last, and costs the same.
    const bare = Array.from({ length: 50 }, () => "c").join(" | ")
    expect((await made([bare, Array.from({ length: 50 }, () => "---").join(" | "), ...Array.from({ length: 100 }, () => bare)].join("\n"))).refused).toMatch(REFUSED)
    expect(notes()).toBe(before)
    const note = (await made(lines(2000))).note
    expect(note.path).toMatch(/^people\//)

    expect((await save(owner, note.path, note.revision, { append: lines(2001, "more") })).refused).toMatch(REFUSED)
    expect((await save(owner, note.path, note.revision, { body: `${note.body}\n${lines(2001, "more")}` })).refused).toMatch(REFUSED)
    const longer = (await save(owner, note.path, note.revision, { append: lines(2000, "more") })).note
    expect(longer.body).toContain("more 1999")
    // A note longer than one save may add is still changed: only what differs counts.
    const changed = await save(owner, note.path, longer.revision, { body: longer.body.replace("item 7\n", "item seven\n") })
    expect(changed.note.body).toContain("item seven")
  }, 60_000)

  it("counts the canvas: its cards and arrows, and the lines and cells of what a card says", async () => {
    const owner = await heavy()
    const canvas = (...held: string[]) => ["```canvas", ...held, "```"].join("\n")
    const cards = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `card c${from + i}: words`)
    const made = (body: string) => call(owner, "create_note", { title: "Cards", body, folder: "people:" })
    const over = [
      canvas(...cards(201)),
      canvas(...cards(100), ...Array.from({ length: 60 }, (_, i) => `arrow c${i} -> c${i + 1}`),
        ...Array.from({ length: 41 }, (_, i) => `text t${i}: words`)),
      // The canvas block's reader takes a bare carriage return for a line's end.
      canvas(...cards(201)).replaceAll("\n", "\r"),
      canvas(`card long: ${"line\\n".repeat(2000)}last`),
      canvas(`card wide: |${" c |".repeat(50)}${`\\n|${" c |".repeat(50)}`.repeat(100)}`),
    ]
    for (const body of over) expect((await made(body)).refused, body.slice(0, 40)).toMatch(REFUSED)

    const note = (await made(canvas(...cards(200)))).note
    expect(note.body.match(/^card [\w-]+: words$/gm)).toHaveLength(200)
    expect((await save(owner, note.path, note.revision, { append: canvas(...cards(201, 200)) })).refused).toMatch(REFUSED)
    const more = await save(owner, note.path, note.revision, { append: canvas(...cards(200, 200)) })
    expect(more.note.body.match(/^card [\w-]+: words$/gm)).toHaveLength(400)
  }, 60_000)

  it("shares one save between prose, table cells, the canvas and formatting marks", async () => {
    const owner = await heavy()
    const made = (...held: string[]) => call(owner, "create_note", { title: "Mix", body: held.join("\n\n"), folder: "people:" })
    const table = (rows: number, columns: number) => [`|${" h |".repeat(columns)}`, `|${" --- |".repeat(columns)}`,
      ...Array.from({ length: rows - 2 }, () => `|${" c |".repeat(columns)}`)].join("\n")
    const cards = (n: number) => ["```canvas", ...Array.from({ length: n }, (_, i) => `card c${i}: words`), "```"].join("\n")
    // Forty marks a line.
    const marked = (n: number) => Array.from({ length: n }, () => `- ${"*a* ".repeat(20)}`).join("\n")

    for (const [what, body] of [
      ["a whole table and a whole canvas", [table(500, 10), cards(200)]],
      ["more than half of each", [table(260, 10), cards(110)]],
      ["narrow rows, as so many cells more", [table(1251, 1)]],
      ["marks", [marked(240)]],
      ["marks on a canvas", [cards(150), marked(60)]],
    ] as const) expect((await made(...body)).refused, what).toMatch(REFUSED)
    expect((await made(table(250, 10), cards(99))).note.path).toMatch(/^people\//)
  }, 60_000)

  it("does not make a save twice that was written before the gateway failed over its title", async () => {
    const owner = await heavy()
    const { note } = await call(owner, "create_note", { title: "Before", body: "Start", folder: "people:" })
    const change = { title: "After", append: "Once only" }
    const real = w.h.context.humanNotes!
    w.h.context.humanNotes = {
      ...real, open: (noteId: string) => Object.assign(real.open(noteId), { recordFiles: async () => { throw new Error("stopped") } }),
    }
    try {
      expect((await save(owner, note.path, note.revision, change)).refused).toBeDefined()
    } finally {
      w.h.context.humanNotes = real
    }
    const again = await save(owner, note.path, note.revision, change)
    expect(again.note.body.match(/Once only/g)).toHaveLength(1)
  }, 60_000)

  /** As the helper answers a save it ended itself over, and as it answers one that another's doing stopped. */
  const answering = (why: "large" | "busy") => {
    const real = w.h.context.humanNotes!
    w.h.context.humanNotes = {
      ...real, open: (noteId: string) => Object.assign(real.open(noteId), { write: async () => ({ refused: why }) }),
    }
    return () => void (w.h.context.humanNotes = real)
  }
  const cardsFrom = (from: number) =>
    ["```canvas", ...Array.from({ length: 200 }, (_, i) => `card c${from + i}: words`), "```"].join("\n")

  it.each([
    ["a long note", lines(1001), 0],
    ["a note of many cards", cardsFrom(0), 2],
  ])("says of a save that was too much for %s not to send it again", async (_which, body, more) => {
    const owner = await heavy()
    let note = (await call(owner, "create_note", { title: "Long", body, folder: "people:" })).note
    for (let n = 1; n <= more; n++) note = (await save(owner, note.path, note.revision, { append: cardsFrom(n * 200) })).note
    const restore = answering("large")
    try {
      const appended = (await save(owner, note.path, note.revision, { append: "x" })).refused
      expect(appended).toMatch(/\(413 too large\).*too long.*Do not send the same save again/)
      // One whose append failed is never told to use append.
      expect(appended).not.toContain("with append")
      // A long note's text that cannot be changed can still be added to, and the answer says so.
      const changed = (await save(owner, note.path, note.revision, { body: `${note.body} x` })).refused
      expect(changed).toMatch(/\(413 too large\).*added with append may still be taken.*Tell the person/)
    } finally {
      restore()
    }
  }, 60_000)

  it("says of a save that was too much for a short note to send it in smaller parts", async () => {
    const owner = await heavy()
    const { note } = await call(owner, "create_note", { title: "Short", body: "Start", folder: "people:" })
    const restore = answering("large")
    try {
      expect((await save(owner, note.path, note.revision, { append: "x" })).refused)
        .toMatch(/\(413 too large\).*Do not send the same again.*smaller parts.*tell the person/)
      // Text that was to be changed is not to be added below what is there.
      expect((await save(owner, note.path, note.revision, { body: `${note.body} x` })).refused)
        .toMatch(/\(413 too large\).*Do not send the same again.*change less of the text at a time.*append only for text that is new/)
    } finally {
      restore()
    }
  }, 60_000)

  /** A note of `count` paragraphs that somebody types into, every fiftieth, after the agent has read it. */
  async function typedMeanwhile(owner: string, count: number) {
    const words = (i: number) => `Paragraph ${i} says something of item ${i}.`
    const body = Array.from({ length: count }, (_, i) => words(i)).join("\n\n")
    const { note } = await call(owner, "create_note", { title: "Typed in", body, folder: "people:" })
    const id = note.path.slice("people/".length, -".md".length)
    const typed = Array.from({ length: Math.floor(count / 50) }, (_, n) => n * 50 + 25)
    await type(id, (doc) => {
      for (const block of doc.getMap<Y.Map<unknown>>("blocks").values()) {
        const text = block.get("prop:text")
        const at = text instanceof Y.Text ? typed.find((i) => text.toString() === words(i)) : undefined
        if (at !== undefined) (text as Y.Text).insert((text as Y.Text).length, ` typed${at}`)
      }
    })
    const reworded = ["A new first paragraph.", ...Array.from({ length: count }, (_, i) => `Paragraph ${i} now says something about item ${i}.`)]
    return { note, typed, body: reworded.join("\n\n") }
  }

  it("keeps what a person typed in its own paragraph when as many are reworded as can be told apart", async () => {
    const owner = await heavy()
    const { note, typed, body } = await typedMeanwhile(owner, 490)
    const saved = (await save(owner, note.path, note.revision, { body })).note.body as string
    for (const i of typed) expect(saved.split("\n").find((line) => line.includes(`typed${i}`))).toContain(`item ${i}.`)
  }, 60_000)

  it("writes nothing of a save that rewords more than can be told apart, and says to change less", async () => {
    const owner = await heavy()
    const { note, typed, body } = await typedMeanwhile(owner, 520)
    expect((await save(owner, note.path, note.revision, { body })).refused)
      .toMatch(/\(413 too large\).*too much of the note at once.*Do not send the same again/)
    const now = (await read(owner, note.path.slice("people/".length, -".md".length))).note.body as string
    expect(now).not.toContain("now says")
    for (const i of typed) expect(now).toContain(`item ${i}. typed${i}`)
  }, 60_000)

  it("holds the rows of a table to the same", async () => {
    const owner = await heavy()
    const table = (word: string, rows: number) =>
      ["| n | what |", "| --- | --- |", ...Array.from({ length: rows }, (_, i) => `| ${i} | ${word} ${i} |`)].join("\n")
    const page = (...held: string[]) => held.join("\n\n")
    const was = page("First line of the page.", "Second line of the page.", table("item", 600), "Last line of the page.")
    const { note } = await call(owner, "create_note", { title: "Rows", body: was, folder: "people:" })
    const id = note.path.slice("people/".length, -".md".length)
    const before = (await read(owner, id)).note
    // Lines above and below the table are changed and added to, and none of that may be written either.
    const body = page("First line of the page, changed.", "A new line.", "Second line of the page, changed.",
      table("the thing numbered", 601), "Last line of the page, changed.")
    expect((await save(owner, note.path, before.revision, { body })).refused).toMatch(/\(413 too large\).*too much of the note at once/)
    const now = (await read(owner, id)).note
    expect(now.body).toBe(before.body)
    expect(now.revision).toBe(before.revision)
  }, 60_000)

  it("says to try again where a save was stopped by no doing of its own, however long the note", async () => {
    const owner = await heavy()
    const { note } = await call(owner, "create_note", { title: "Busy", body: lines(1001), folder: "people:" })
    const restore = answering("busy")
    try {
      expect((await save(owner, note.path, note.revision, { append: "x" })).refused).toMatch(/HTTP 503.*Try again/)
    } finally {
      restore()
    }
  }, 60_000)
})

describe("how deep what an agent saves may go", () => {
  const save = (sessionId: string, id: string, revision: string, change: Record<string, unknown>) =>
    call(sessionId, "update_note", { path: pathOf(id), expectedRevision: revision, ...change })
  const REFUSED = /\(413 too large\).*blocks go only so deep.*Do not send the same again/
  /** What makes blocks this far under one another, in each of the ways Markdown has. */
  const ways = (deep: number): string[] => [
    ...["- ", "1. ", "> "].map((mark) => `${mark.repeat(deep)}word`),
    `Words\n\n\`\`\`canvas\ncard a: ${"- ".repeat(deep)}word\n\`\`\``,
    Array.from({ length: deep }, (_, i) => `${"  ".repeat(i)}- word`).join("\n"),
  ]

  it("refuses a new note, a body and an append that would go past the bound, and changes nothing", async () => {
    const owner = await chat("for the operator")
    const notes = () => w.h.db.prepare("SELECT COUNT(*) FROM human_notes").pluck().get() as number
    const id = await operatorNote("Depth", "Start")
    const before = (await read(owner, id)).note
    const count = notes()

    for (const deep of [...ways(MAX_BLOCK_DEPTH + 1), ...ways(MAX_BLOCK_DEPTH)]) {
      expect((await call(owner, "create_note", { title: "Deep", body: deep, folder: "people:" })).refused, deep).toMatch(REFUSED)
      expect((await save(owner, id, before.revision, { body: `${before.body}\n\n${deep}` })).refused, deep).toMatch(REFUSED)
      expect((await save(owner, id, before.revision, { append: deep })).refused, deep).toMatch(REFUSED)
    }

    expect(notes()).toBe(count)
    expect((await read(owner, id)).note.revision).toBe(before.revision)
  }, 60_000)

  it("takes what reaches the bound, and a divider however it is spaced", async () => {
    const owner = await chat("for the operator")
    const [list, , quote, , lines] = ways(MAX_BLOCK_DEPTH - 1)
    for (const body of [list, quote, lines, `Words\n\n${"- ".repeat(MAX_BLOCK_DEPTH + 5)}`]) {
      expect((await call(owner, "create_note", { title: "Deep", body, folder: "people:" })).note?.body).toBeDefined()
    }
  }, 30_000)
})

describe("the folder for a person's note", () => {
  /** What the knowledge folder holds under a name that reads as "people:". */
  const filed = () => {
    const at = path.join(process.env.HUNDREDFOLD_HOME!, "knowledge")
    const held = fs.existsSync(at) ? fs.readdirSync(at, { recursive: true }).map(String) : []
    return held.filter((name) => /people[^\p{L}\p{N}/\\]*[:\uFF1A\uFE55\uA789\u2236]/iu.test(name))
  }

  it("is taken with spaces round it, and refused where it only nearly says so", async () => {
    const owner = await chat("for the operator")
    for (const folder of [" people:", "people: "]) {
      expect((await call(owner, "create_note", { title: "Spaced", folder })).note.path, folder).toMatch(/^people\//)
    }
    const near = ["People:", "PEOPLE:", "people:Work", "people:/Work", " people:work", "people :", '"people:"', "'people:'",
      "`people:`", "people\uFF1A", "people\u200B:", "\u200Bpeople:", "knowledge/people:", "Knowledge / people :",
      "team/people:", "work/sub/people :"]
    for (const folder of near) {
      expect((await call(owner, "create_note", { title: "Near", folder })).refused, folder).toMatch(/\(400\).*"people:" and nothing more/)
    }
    const closed = await chat("for the operator", "sealer")
    for (const folder of near) {
      expect((await call(closed, "create_note", { title: "Near", folder })).refused, folder).toContain("(400)")
    }
    for (const folder of ["people", "people/work", "people-ops"]) {
      expect((await call(owner, "create_note", { title: "Ordinary", folder })).refused, folder).toBeUndefined()
    }
    expect(filed()).toEqual([])
  })
})
