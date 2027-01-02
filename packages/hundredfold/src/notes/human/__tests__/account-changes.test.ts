import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import WebSocket from "ws"
import * as Y from "yjs"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import type { StartHelper } from "../helper-host.js"
import { GUARD } from "../live-guard.js"
import type { Page } from "./socket-client.js"
import type { Person, SocketWorld } from "./socket-world.js"

/**
 * T062 (specs/025-notes-canvas: data-model.md, "States of a note"): what removing, disabling and demoting an account, and
 * confirming and handing over the operator, do to notes, asked of a real gateway as each person and agent, before and
 * after.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-accounts-"))

const helper = vi.hoisted(() => ({ start: undefined as undefined | StartHelper }))
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}))

/** Set, the gateway is taken to have stopped between writing an account's removal and clearing the purged notes' files. */
const cut = vi.hoisted(() => ({ short: false }))
vi.mock("../purge.js", async (original) => {
  const purge = await original<typeof import("../purge.js")>()
  return { ...purge, clearPurged: (...asked: Parameters<typeof purge.clearPurged>) => (cut.short ? undefined : purge.clearPurged(...asked)) }
})

GUARD.budgetMs = GUARD.longBudgetMs = Infinity

let w: SocketWorld
let blocks: typeof import("./live-world.js")

/** A department closed to the company's other agents. */
const CLOSED = "sealed"

function writeDepartment(): void {
  const dir = path.join(process.env.HUNDREDFOLD_HOME!, "org", CLOSED)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "department.yaml"), `name: ${CLOSED}\nscope: scoped\n`)
  fs.writeFileSync(path.join(dir, "sealer.yaml"),
    `name: sealer\ndisplayName: Sealer\ndepartment: ${CLOSED}\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n`)
}

beforeAll(async () => {
  writeDepartment()
  helper.start = (await import("./in-process.js")).inProcess({})
  blocks = await import("./live-world.js")
  w = await (await import("./socket-world.js")).startSocketWorld()
}, 120_000)

const watching = new Set<WebSocket>()

afterEach(() => {
  w.closePages()
  for (const socket of watching) socket.terminate()
  watching.clear()
})

let stopAgain: (() => Promise<void>) | undefined

afterAll(async () => {
  await w?.stopGateway()
  await stopAgain?.()
}, 60_000)

const op = () => w.op
const at = (id: string, rest = ""): string => `/api/human-notes/${id}${rest}`

const status = async (who: Person, url: string): Promise<number> => (await w.request(who, "GET", url)).status

interface Listed { id: string; role: string; owner?: { id: string; name: string }; closedToAgents: boolean }

const listed = async (who: Person, id: string): Promise<Listed | undefined> =>
  ((await w.request(who, "GET", "/api/human-notes")).body.notes as Listed[]).find((note) => note.id === id)

const found = async (who: Person, word: string): Promise<string[]> =>
  ((await w.request(who, "GET", `/api/human-notes?q=${word}`)).body.notes as Listed[]).map((note) => note.id)

async function ok(who: Person, method: string, url: string, body?: unknown): Promise<any> {
  const answer = await w.request(who, method, url, body)
  expect(answer.status, `${method} ${url} ${JSON.stringify(answer.body)}`).toBeLessThan(300)
  return answer.body
}

const give = (from: Person, id: string, to: Person, role: "read" | "edit") => ok(from, "PUT", at(id, `/people/${to.id}`), { role })
const person = (id: string) => `/api/people/${id}`
const removes = (account: Person) => ok(op(), "DELETE", person(account.id))

function paragraph(doc: Y.Doc): Y.Text {
  const block = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:paragraph")!
  return block.get("prop:text") as Y.Text
}

/** Types on the page, and answers once the gateway has said it is saved. */
async function types(page: Page, words: string): Promise<void> {
  const saved = page.notices("saved").at(-1)?.upTo ?? 0
  page.type((doc) => paragraph(doc).insert(paragraph(doc).length, words))
  await page.saved(saved + 1)
}

const wordsIn = (page: Page): string => paragraph(page.doc).toString()

/** A note of theirs with these words in it. */
async function noteWith(who: Person, words: string): Promise<string> {
  const id = await w.make(who, `About ${words}`)
  const page = await w.open(who, id)
  await types(page, words)
  page.close()
  return id
}

async function uploads(who: Person, id: string, words: string): Promise<void> {
  const form = new FormData()
  form.set("file", new Blob([words]), `${words}.txt`)
  const added = await fetch(`${w.base}${at(id, "/files")}`, {
    method: "POST", body: form, headers: { cookie: who.cookie, origin: w.base, "sec-fetch-site": "same-origin" },
  })
  expect(added.status).toBe(201)
}

const folder = (id: string): string => path.join(process.env.HUNDREDFOLD_HOME!, "human-notes", id)

const HELD = [
  "docs", "updates", "reads", "stops", "departments", "copies", "app_starts", "files", "sources", "uploads", "changes",
  "records", "versions", "unplaced", "replaced",
]

/** What is left of a note besides its row and its people: the tables with rows of it, and its files. */
function leftOf(id: string): string[] {
  const held = HELD.filter((table) => w.db.prepare(`SELECT 1 FROM human_note_${table} WHERE note_id = ?`).get(id) !== undefined)
  const words = w.db.prepare("SELECT 1 FROM human_notes_fts f JOIN human_notes n ON n.num = f.rowid WHERE n.id = ?").get(id)
  return [...held, ...(words ? ["search"] : []), ...(fs.existsSync(folder(id)) ? ["folder"] : [])]
}

const rowOf = (id: string) => w.db.prepare("SELECT owner, open_to_company AS open, purged_at AS purgedAt FROM human_notes WHERE id = ?")
  .get(id) as { owner: string | null; open: number; purgedAt: string | null }
const peopleOf = (id: string): string[] =>
  w.db.prepare("SELECT person FROM human_note_people WHERE note_id = ? ORDER BY person").pluck().all(id) as string[]

let chats = 0

/** A chat of an ordinary agent: one a person started and that acts for them, or one with nobody behind it. */
async function chat(of: Person | "nobody", employee = "alice"): Promise<string> {
  const { createSession } = await import("../../../sessions/registry.js")
  const { recordRequester } = await import("../../../calendar/privacy/requesters.js")
  const { NOTE_NOBODY } = await import("../../../calendar/privacy/session-people.js")
  const ref = `web:note-accounts-${++chats}`
  const slot = of === "nobody" ? undefined : of === w.op ? "@operator" : of.slot
  const { id } = createSession({
    engine: "claude", source: "web", sourceRef: ref, sessionKey: ref, employee,
    people: [slot ?? "nobody"], noteBehind: (slot ? [slot] : NOTE_NOBODY) as never,
  } as never)
  if (slot) recordRequester(w.db, id, { person: slot, source: "connector", scopeBoard: null })
  return id
}

/** The status the agent's tool server is answered when it reads the note. */
async function agentReads(sessionId: string, noteId: string): Promise<number> {
  const identity = await import("../../../mcp/identity.js")
  const res = await fetch(`${w.base}/api/notes/read?path=${encodeURIComponent(`people/${noteId}.md`)}`, {
    headers: {
      authorization: `Bearer ${w.token}`,
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: sessionId,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
    },
  })
  return res.status
}

/** A browser that is paired with the gateway and signed in to no account. */
async function pairedBrowser(): Promise<Person> {
  const { createAuthSession } = await import("../../../gateway/auth.js")
  const { authCookieHeaders } = await import("../../../gateway/auth-cookies.js")
  const home = process.env.HUNDREDFOLD_HOME!
  const from = { headers: {}, socket: { remoteAddress: "203.0.113.9" } } as never
  const { secret, device } = createAuthSession(home, from, { name: "Paired browser", kind: "remote" })
  const cookie = authCookieHeaders(secret, device.id, home).map((header) => header.split(";")[0]).join("; ")
  return { cookie, id: "", slot: "@operator" }
}

/** What an app is told of notes, from now on. */
async function told(who: Person): Promise<{ id: string; action: string }[]> {
  const heard: { id: string; action: string }[] = []
  const socket = new WebSocket(`ws://127.0.0.1:${w.port}/ws`, { headers: { cookie: who.cookie }, origin: w.base })
  watching.add(socket)
  socket.on("message", (data) => {
    const frame = JSON.parse(String(data)) as { event: string; payload: { id: string; action: string } }
    if (frame.event === "human-notes:changed") heard.push(frame.payload)
  })
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject) })
  return heard
}

const saidOf = (heard: { id: string; action: string }[], id: string): string[] =>
  [...new Set(heard.filter((one) => one.id === id).map((one) => one.action))]

const until = (what: () => unknown) => vi.waitFor(() => expect(what()).toBeTruthy(), { timeout: 10_000 })

describe("an account is removed", () => {
  it("purges what was only theirs, leaves what is shared with its people, and purges that with the last of them", async () => {
    const sam = await w.join("sam@example.test", "member")
    const kim = await w.join("kim@example.test", "member")
    const alone = await noteWith(sam, "larkspur")
    await uploads(sam, alone, "receipt")
    const shared = await noteWith(sam, "foxglove")
    await give(sam, shared, w.mo, "edit")
    await uploads(sam, shared, "plan")
    const binned = await noteWith(sam, "teasel")
    await give(sam, binned, w.mo, "edit")
    await ok(sam, "DELETE", at(binned))
    const opsNote = await noteWith(op(), "yarrow")
    await give(op(), opsNote, sam, "edit")
    // One that had already lost its owner, and that only Sam is left on.
    const orphan = await noteWith(kim, "borage")
    await give(kim, orphan, sam, "read")
    await removes(kim)
    expect(rowOf(orphan)).toMatchObject({ owner: null, purgedAt: null })
    w.db.prepare("INSERT INTO human_note_app_starts (note_id, person, app, path, at) VALUES (?, ?, 'clock', '/a', ?)")
      .run(opsNote, sam.slot, new Date().toISOString())

    const [mine, theirs] = [await chat(w.mo), await chat(sam)]
    expect(await status(sam, at(alone))).toBe(200)
    expect(await status(w.mo, at(shared))).toBe(200)
    expect(await status(w.mo, at(alone))).toBe(404)
    expect(await agentReads(theirs, alone)).toBe(200)
    expect(await agentReads(mine, shared)).toBe(200)
    expect(await agentReads(mine, alone)).toBe(404)
    expect(await listed(w.mo, shared)).toMatchObject({ role: "editor", owner: { name: "sam" } })
    expect(await found(w.mo, "foxglove")).toEqual([shared])
    expect(leftOf(alone)).toEqual(expect.arrayContaining(["updates", "files", "search", "folder"]))

    const page = await w.open(w.mo, shared)
    await types(page, " before")
    const mos = await told(w.mo)
    expect((await ok(op(), "GET", `${person(sam.id)}/removal`))).toEqual({ notes: { deleted: 3, stays: 1 } })
    await removes(sam)

    for (const id of [alone, binned, orphan]) {
      expect(leftOf(id), id).toEqual([])
      expect(rowOf(id).purgedAt, id).not.toBeNull()
      for (const who of [op(), w.eve, w.mo]) expect(await status(who, at(id))).toBe(404)
    }
    expect(rowOf(shared)).toMatchObject({ owner: null, open: 0, purgedAt: null })
    expect(peopleOf(shared)).toEqual([w.mo.slot])
    expect(peopleOf(opsNote)).toEqual([])
    expect(w.db.prepare("SELECT 1 FROM human_note_app_starts WHERE person = ?").get(sam.slot)).toBeUndefined()
    expect(await status(sam, at(shared))).toBe(401)
    expect(await status(op(), at(shared))).toBe(404)
    expect(await status(w.eve, at(shared))).toBe(404)
    expect(await status(op(), at(opsNote))).toBe(200)
    expect(await agentReads(theirs, shared)).not.toBe(200)
    expect(await agentReads(mine, shared)).toBe(200)
    expect(await agentReads(await chat("nobody"), shared)).toBe(404)
    // Still somebody else's, and not listed as Mo's own.
    expect(await listed(w.mo, shared)).toMatchObject({ role: "editor", owner: { id: "", name: "Former member" } })
    expect(await found(w.mo, "foxglove")).toEqual([shared])
    expect(await found(w.mo, "teasel")).toEqual([])
    await until(() => saidOf(mos, shared).includes("updated"))

    // The page Mo had open goes on, with nothing they typed lost.
    await types(page, " after")
    expect(page.code()).toBeUndefined()
    expect(wordsIn(page)).toBe("foxglove before after")
    expect((await ok(w.mo, "GET", at(shared))).markdown).toContain("foxglove before after")

    await removes(w.mo)
    expect(leftOf(shared)).toEqual([])
    expect(rowOf(shared).purgedAt).not.toBeNull()
    expect(await page.closed).toBeGreaterThan(0)
    w.mo = await w.join("mo-again@example.test", "member")
  }, 120_000)

  it("tells whoever removes it how many notes go and stay, and removes nothing where more would go than that", async () => {
    const uma = await w.join("uma@example.test", "member")
    const alone = await noteWith(uma, "lovage")
    const shared = await noteWith(uma, "sorrel")
    await give(uma, shared, w.mo, "edit")
    const remove = (told: string) => w.request(op(), "DELETE", `${person(uma.id)}?deletingNotes=${told}`)
    expect(await ok(op(), "GET", `${person(uma.id)}/removal`)).toEqual({ notes: { deleted: 1, stays: 1 } })
    expect(await status(w.mo, `${person(uma.id)}/removal`)).toBeGreaterThanOrEqual(403)
    const second = await noteWith(uma, "chervil")

    expect(await remove("1")).toMatchObject({ status: 409, body: { code: "notes_changed" } })
    expect((await remove("many")).status).toBe(400)
    // Nothing of it was begun: they are still signed in, and every note is there.
    for (const id of [alone, shared, second]) {
      expect(await status(uma, at(id))).toBe(200)
      expect(rowOf(id)).toMatchObject({ owner: uma.slot, purgedAt: null })
    }

    // Fewer than was said is no reason to ask again.
    expect((await remove("5")).status).toBe(200)
    expect(rowOf(alone).purgedAt).not.toBeNull()
    expect(rowOf(shared)).toMatchObject({ owner: null, purgedAt: null })
    expect((await w.request(op(), "GET", `${person(uma.id)}/removal`)).status).toBe(404)
  }, 60_000)

  it("that fails leaves every note as it was", async () => {
    const ada = await w.join("ada@example.test", "member")
    const alone = await noteWith(ada, "sorrel")
    await uploads(ada, alone, "ticket")
    const shared = await noteWith(ada, "comfrey")
    await give(ada, shared, w.mo, "read")
    const before = [rowOf(alone), leftOf(alone), rowOf(shared), leftOf(shared), peopleOf(shared)]

    w.db.exec("CREATE TRIGGER refuse_removal BEFORE DELETE ON users BEGIN SELECT RAISE(ABORT, 'refused'); END")
    try {
      expect((await w.request(op(), "DELETE", person(ada.id))).status).toBeGreaterThanOrEqual(500)
    } finally {
      w.db.exec("DROP TRIGGER refuse_removal")
    }

    expect([rowOf(alone), leftOf(alone), rowOf(shared), leftOf(shared), peopleOf(shared)]).toEqual(before)
    expect(await status(w.mo, at(shared))).toBe(200)
  }, 60_000)
})

describe("an account is disabled", () => {
  it("changes nothing in the notes, cuts off its pages and agents, and gives all back when it is enabled", async () => {
    const dot = await w.join("dot@example.test", "member")
    const theirs = await noteWith(dot, "mallow")
    await give(dot, theirs, w.mo, "edit")
    const mos = await noteWith(w.mo, "vetch")
    await give(w.mo, mos, dot, "edit")
    const acting = await chat(dot)
    expect(await agentReads(acting, theirs)).toBe(200)
    const page = await w.open(dot, mos)
    const rows = () => [theirs, mos].map((id) => [rowOf(id), leftOf(id), peopleOf(id)])
    const before = rows()
    const heard = await told(w.mo)

    await ok(op(), "PATCH", person(dot.id), { status: "disabled" })

    expect(await page.closed).toBeGreaterThan(0)
    expect(rows()).toEqual(before)
    expect(await status(dot, at(theirs))).toBe(401)
    expect(await agentReads(acting, theirs)).not.toBe(200)
    expect(await status(w.mo, at(theirs))).toBe(200)
    expect(await status(w.mo, at(mos))).toBe(200)
    // The line under the title of both says who can open it, which is no longer Dot.
    await until(() => saidOf(heard, theirs).includes("updated") && saidOf(heard, mos).includes("updated"))
    expect((await ok(w.mo, "GET", at(mos))).audience.people).toEqual([])

    heard.length = 0
    await ok(op(), "PATCH", person(dot.id), { status: "active" })
    await until(() => saidOf(heard, theirs).includes("updated") && saidOf(heard, mos).includes("updated"))
    const login = await fetch(`${w.base}/api/auth/login`, {
      method: "POST", headers: { origin: w.base, "content-type": "application/json" },
      body: JSON.stringify({ email: "dot@example.test", password: "correct horse battery staple" }),
    })
    const again = { ...dot, cookie: login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") }
    expect(await status(again, at(theirs))).toBe(200)
    expect(await status(again, at(mos))).toBe(200)
    expect(await agentReads(await chat(dot), theirs)).toBe(200)
    expect(rows()).toEqual(before)
  }, 60_000)
})

describe("an owner is made a member", () => {
  it("closes their notes to the company's agents and to departments, and keeps them closed", async () => {
    const fay = await w.join("fay@example.test", "owner")
    const note = await noteWith(fay, "campion")
    await give(fay, note, w.mo, "edit")
    await ok(fay, "PUT", at(note, "/access"), { openToCompany: true, departments: [CLOSED] })
    const binned = await noteWith(fay, "tansy")
    await ok(fay, "PUT", at(binned, "/access"), { openToCompany: true, departments: [CLOSED] })
    await ok(fay, "DELETE", at(binned))
    const [company, department] = [await chat("nobody"), await chat("nobody", "sealer")]
    expect(await agentReads(company, note)).toBe(200)
    expect(await agentReads(department, note)).toBe(200)
    const page = await w.open(w.mo, note)
    const mos = await told(w.mo)

    await ok(op(), "PATCH", person(fay.id), { instanceRole: "member" })

    for (const id of [note, binned]) {
      expect(rowOf(id)).toMatchObject({ owner: fay.slot, open: 0, purgedAt: null })
      expect(w.db.prepare("SELECT 1 FROM human_note_departments WHERE note_id = ?").get(id)).toBeUndefined()
    }
    expect(await agentReads(company, note)).toBe(404)
    expect(await agentReads(department, note)).toBe(404)
    await until(() => saidOf(mos, note).includes("updated"))
    expect((await ok(w.mo, "GET", at(note))).audience.agents).toBe("theirs")
    await types(page, " kept")
    expect(page.code()).toBeUndefined()

    await ok(op(), "PATCH", person(fay.id), { instanceRole: "owner" })
    expect(await agentReads(await chat("nobody"), note)).toBe(404)
    expect(rowOf(note)).toMatchObject({ open: 0 })
  }, 60_000)
})

describe("the operator's account", () => {
  const confirm = (by: Person, account: Person) =>
    ok(by, "PATCH", "/api/calendar/operator-account", { accountId: account.id, confirm: true })

  it("once confirmed, and once handed over, moves the operator's notes with it and changes none of them", async () => {
    // As before anybody was confirmed, when every instance owner stands for the operator.
    w.db.prepare("DELETE FROM calendar_operator_account").run()
    w.db.prepare("DELETE FROM calendar_operator_events").run()
    const note = await noteWith(op(), "bistort")
    expect(rowOf(note).owner).toBe("@operator")
    const before = [rowOf(note), leftOf(note)]
    expect(await status(w.eve, at(note))).toBe(200)
    let eves = await w.open(w.eve, note)
    let heard = await told(w.eve)
    const paired = await pairedBrowser()
    expect(await listed(paired, note)).toMatchObject({ role: "owner" })
    const unsigned = await told(paired)

    await confirm(op(), op())

    await until(() => saidOf(heard, note).includes("gone") && saidOf(unsigned, note).includes("gone"))
    expect(await status(paired, at(note))).toBe(404)
    expect(await eves.closed).toBeGreaterThan(0)
    expect(await status(w.eve, at(note))).toBe(404)
    expect(await listed(w.eve, note)).toBeUndefined()
    expect(await status(op(), at(note))).toBe(200)

    const ops = await w.open(op(), note)
    heard = await told(w.eve)
    const olds = await told(op())

    await confirm(op(), w.eve)

    await until(() => saidOf(heard, note).includes("updated") && saidOf(olds, note).includes("gone"))
    expect(await ops.closed).toBeGreaterThan(0)
    expect(await status(op(), at(note))).toBe(404)
    expect(await status(w.eve, at(note))).toBe(200)
    expect(await listed(w.eve, note)).toMatchObject({ role: "owner" })
    eves = await w.open(w.eve, note)
    expect(wordsIn(eves)).toBe("bistort")
    expect([rowOf(note), leftOf(note)]).toEqual(before)
  }, 60_000)
})

/** Last: it stops the gateway the others use. */
describe("a gateway that stops in the middle of a removal", () => {
  it("has the rest done when it next starts", async () => {
    const gil = await w.join("gil@example.test", "member")
    const alone = await noteWith(gil, "spurge")
    await uploads(gil, alone, "invoice")
    const shared = await noteWith(gil, "madder")
    await give(gil, shared, w.mo, "edit")

    cut.short = true
    await removes(gil)
    await w.stopGateway()
    cut.short = false
    expect(leftOf(alone)).toEqual(expect.arrayContaining(["files", "folder"]))
    const { startGateway } = await import("../../../gateway/server.js")
    const { loadConfig } = await import("../../../shared/config.js")
    stopAgain = await startGateway(loadConfig())
    w.db = (await import("../../../shared/db.js")).initDb()

    expect(leftOf(alone)).toEqual([])
    expect(await status(w.mo, at(alone))).toBe(404)
    expect(rowOf(shared)).toMatchObject({ owner: null, purgedAt: null })
    expect(await status(w.mo, at(shared))).toBe(200)
    expect(wordsIn(await w.open(w.mo, shared))).toBe("madder")
  }, 60_000)
})
