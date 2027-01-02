import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { AccessWorld } from "./access-world.js"
import type { Faults } from "./in-process.js"
import { elementsOf } from "../markdown/surface.js"

/**
 * T024 (specs/025-notes-canvas, FR-018, FR-021, FR-030 to FR-036): the routes of a person's own notes, asked on a real
 * gateway with its own port and a temporary home, with the notes helper run in the test's process.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-routes-"))

let w: AccessWorld
let helper: typeof import("./in-process.js")
let blocks: typeof import("./live-world.js")
let access: typeof import("../access.js")
let events: typeof import("../events.js")
let purging: typeof import("../purge.js")
let feed: typeof import("../../../calendar/privacy/feed.js")
let restoring: typeof import("../restore.js")

/** What the helper is made to do, for the one test that needs it to fail. */
const faults: Faults = {}

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  helper = await import("./in-process.js")
  blocks = await import("./live-world.js")
  access = await import("../access.js")
  events = await import("../events.js")
  purging = await import("../purge.js")
  feed = await import("../../../calendar/privacy/feed.js")
  restoring = await import("../restore.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db, {
    dies: (message) => faults.dies?.(message),
    changed: (id) => events.tellNoteChanged(w.h.context.emit, id, "updated"),
  })
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const DAY = 24 * 60 * 60 * 1000
const UNKNOWN = "n999999999999999"

/** As the app asks: a browser of this gateway, with its cookie. */
const ask = (cookie: string | undefined, method: string, url: string, body?: unknown): Promise<BoardReply> =>
  w.h.request(method, url, { cookie, body, headers: { "sec-fetch-site": "same-origin" } })

async function make(cookie: string, body: Record<string, unknown> = {}): Promise<string> {
  const made = await ask(cookie, "POST", "/api/human-notes", body)
  expect(made.status, made.text).toBe(201)
  return made.body.note.id
}

const listOf = async (cookie: string): Promise<Array<Record<string, any>>> => {
  const list = await ask(cookie, "GET", "/api/human-notes")
  expect(list.status).toBe(200)
  return list.body.notes
}
const inList = async (cookie: string, id: string): Promise<Record<string, any> | undefined> =>
  (await listOf(cookie)).find((note) => note.id === id)

/** Shares a note as sharing will: a row. There is no route for it yet. */
const share = (id: string, person: string, role: "read" | "edit"): void =>
  void w.h.db.prepare("INSERT OR REPLACE INTO human_note_people (note_id, person, role, since) VALUES (?, ?, ?, ?)")
    .run(id, person, role, new Date().toISOString())

const row = (id: string): Record<string, any> =>
  w.h.db.prepare("SELECT * FROM human_notes WHERE id = ?").get(id) as Record<string, any>
const count = (table: string, id: string): number =>
  w.h.db.prepare(`SELECT count(*) FROM ${table} WHERE note_id = ?`).pluck().get(id) as number

/** Writes into a note through its live document, as a page will. */
async function write(id: string, work: (doc: Y.Doc) => void): Promise<void> {
  const held = w.h.context.humanNotes!.open(id)
  const written = await held.write({ person: "@operator" }, helper.writing((doc) => ({ result: work(doc) })), () => true)
  await held.recordFiles({ person: "@operator" })
  held.release()
  expect(written).toHaveProperty("seq")
}

/** The first block of the page that words are typed in. */
function paragraph(doc: Y.Doc): Y.Text {
  const block = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:paragraph")!
  return block.get("prop:text") as Y.Text
}

describe("making and reading a note", () => {
  it("makes one that is the maker's, private unless they are the operator, and lists and draws it", async () => {
    const mine = await make(w.op.cookie, { title: "Release plan", folder: "Work/Product" })
    expect(mine).toMatch(/^[A-Za-z0-9_-]{16}$/)
    expect(row(mine)).toMatchObject({ owner: "@operator", open_to_company: 1, locked: 0, folder: "Work/Product", title: "Release plan" })
    const theirs = await make(w.mo.cookie)
    expect(row(theirs)).toMatchObject({ owner: w.moSlot, open_to_company: 0, title: "", folder: "" })
    const second = await make(w.eve.cookie)
    expect(row(second)).toMatchObject({ owner: w.eve.slot, open_to_company: 0 })

    await write(mine, (doc) => void paragraph(doc).insert(0, "Ship on Friday."))
    expect(await inList(w.op.cookie, mine)).toMatchObject({
      title: "Release plan", folder: "Work/Product", preview: "Ship on Friday.", hasCanvas: false, role: "owner", locked: false,
      closedToAgents: false, deletedAt: null,
    })
    expect(await inList(w.mo.cookie, theirs)).toMatchObject({ role: "owner", closedToAgents: true })
    expect(await inList(w.mo.cookie, mine)).toBeUndefined()
    expect(await inList(w.op.cookie, theirs)).toBeUndefined()

    const drawn = await ask(w.op.cookie, "GET", `/api/human-notes/${mine}`)
    expect(drawn.body.note).toMatchObject({ id: mine, title: "Release plan", role: "owner" })
    expect(drawn.body.markdown).toContain("Ship on Friday.")
    expect(drawn.body).toMatchObject({ stopped: [], departments: [] })
  })

  it("shows a note shared with somebody as theirs to read or edit, under its owner's name", async () => {
    const id = await make(w.op.cookie, { title: "Budget" })
    share(id, w.moSlot, "read")
    expect(await inList(w.mo.cookie, id)).toMatchObject({ role: "viewer", owner: { id: "@operator", name: "Operator" } })
    const drawn = await ask(w.mo.cookie, "GET", `/api/human-notes/${id}`)
    expect(drawn.status).toBe(200)
    // Only whoever may edit is told of stopped agents, and only the owner of departments.
    expect(Object.keys(drawn.body).sort()).toEqual(["appStarts", "apps", "audience", "markdown", "note"])
    share(id, w.moSlot, "edit")
    expect(await inList(w.mo.cookie, id)).toMatchObject({ role: "editor" })
    expect(Object.keys((await ask(w.mo.cookie, "GET", `/api/human-notes/${id}`)).body).sort()).toEqual(["appStarts", "apps", "audience", "markdown", "note", "stopped"])
  })

  it("says a note has a canvas while something is on it that is not the page", async () => {
    const id = await make(w.op.cookie)
    const hasCanvas = async (): Promise<boolean> => (await inList(w.op.cookie, id))!.hasCanvas
    const page = (doc: Y.Doc): string =>
      [...blocks.blocks(doc).keys()].find((key) => blocks.blocks(doc).get(key)!.get("sys:flavour") === "affine:page")!
    expect(await hasCanvas()).toBe(false)
    await write(id, (doc) => {
      blocks.addBlock(doc, "card", "affine:note", page(doc), { "prop:displayMode": "edgeless" })
      elementsOf(doc)!.set("shape", new Y.Map<unknown>([["type", "shape"], ["xywh", "[0,0,9,9]"]]))
    })
    expect(await hasCanvas()).toBe(true)
    await write(id, (doc) => {
      const children = blocks.blocks(doc).get(page(doc))!.get("sys:children") as Y.Array<string>
      children.delete(children.toArray().indexOf("card"))
      blocks.blocks(doc).delete("card")
    })
    expect(await hasCanvas()).toBe(true)
    await write(id, (doc) => elementsOf(doc)!.delete("shape"))
    expect(await hasCanvas()).toBe(false)
  })

  it("draws a note with the size of each app on its page, and counts one straight on the canvas", async () => {
    const id = await make(w.op.cookie)
    const first = (doc: Y.Doc, flavour: string): string =>
      [...blocks.blocks(doc).keys()].find((key) => blocks.blocks(doc).get(key)!.get("sys:flavour") === flavour)!
    const app = (name: string, xywh: string, width: number) =>
      ({ "prop:app": name, "prop:xywh": xywh, "prop:width": width, "prop:height": 360 })
    await write(id, (doc) => {
      blocks.addBlock(doc, "onPage", "affine:embed-app", first(doc, "affine:note"), app("meal-prep", "[0,0,0,0]", 420))
      blocks.addBlock(doc, "onCanvas", "affine:embed-app", first(doc, "affine:surface"), app("timer-two", "[0,0,480,360]", 0))
    })
    const drawn = await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)
    expect(drawn.body.markdown).toContain("```app\nmeal-prep\n```")
    expect(drawn.body.markdown).toContain("app onCanvas: timer-two")
    expect(drawn.body.apps).toEqual([{ width: 420, height: 360 }])
    expect((await inList(w.op.cookie, id))!.hasCanvas).toBe(true)
  })

  it("leaves nothing of a note whose document could not be made", async () => {
    const before = w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()
    faults.dies = (message) => (message.kind === "save" ? { how: "killed" } : undefined)
    try {
      const made = await ask(w.op.cookie, "POST", "/api/human-notes", { title: "Never made" })
      expect(made.status).toBe(503)
    } finally {
      delete faults.dies
    }
    expect(w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()).toBe(before)
    expect(w.h.db.prepare("SELECT count(*) FROM human_notes_fts WHERE human_notes_fts MATCH 'Never'").pluck().get()).toBe(0)
  })

  it.each([
    [{ title: 3 }],
    [{ title: "a".repeat(501) }],
    [{ folder: "a//b" }],
    [{ folder: "../up" }],
    [{ folder: "a\\b" }],
    [{ fromNote: "knowledge/plan.md" }],
    [["a list"]],
  ])("refuses to make one of %j", async (body) => {
    const before = w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()
    expect((await ask(w.op.cookie, "POST", "/api/human-notes", body)).status).toBe(400)
    expect(w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get()).toBe(before)
  })
})

describe("putting a version back", () => {
  it("says why one was not put back", async () => {
    const id = await make(w.op.cookie)
    await write(id, (doc) => void paragraph(doc).insert(0, "words"))
    const versions = await ask(w.op.cookie, "GET", `/api/human-notes/${id}/versions`)
    const restore = () => ask(w.op.cookie, "POST", `/api/human-notes/${id}/versions/${versions.body.versions[0].id}/restore`)
    const most = restoring.MOST_RESTORED.marks
    restoring.MOST_RESTORED.marks = -1
    try {
      expect(await restore()).toMatchObject({ status: 422, body: { code: "version_too_large", error: "This version is too large to put back." } })
    } finally {
      restoring.MOST_RESTORED.marks = most
    }
    faults.dies = (message) => (message.kind === "restore" ? { how: "cpu" } : undefined)
    try {
      expect(await restore()).toMatchObject({ status: 422, body: { code: "version_not_restored", error: "This version could not be put back. Nothing was changed." } })
    } finally {
      delete faults.dies
    }
  })
})

describe("renaming and filing", () => {
  it("lets whoever may edit rename it, in the note itself, and only the owner file it", async () => {
    const id = await make(w.op.cookie, { title: "Old" })
    share(id, w.moSlot, "edit")
    const renamed = await ask(w.mo.cookie, "PATCH", `/api/human-notes/${id}`, { title: "New\nname" })
    expect(renamed.status, renamed.text).toBe(200)
    expect(renamed.body.note.title).toBe("New name")
    expect((await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).body.note.title).toBe("New name")
    const found = await ask(w.op.cookie, "GET", "/api/human-notes")
    expect(found.body.notes.find((note: any) => note.id === id).title).toBe("New name")

    expect((await ask(w.mo.cookie, "PATCH", `/api/human-notes/${id}`, { folder: "Mine" })).status).toBe(403)
    expect((await ask(w.op.cookie, "PATCH", `/api/human-notes/${id}`, { folder: "Money" })).body.note.folder).toBe("Money")
    share(id, w.moSlot, "read")
    expect((await ask(w.mo.cookie, "PATCH", `/api/human-notes/${id}`, { title: "Mine now" })).status).toBe(403)
    expect(row(id).title).toBe("New name")
  })

  it("does not answer a rename as done when the name did not reach the list", async () => {
    const id = await make(w.op.cookie, { title: "Before" })
    faults.dies = (message) => (message.kind === "words" ? { how: "crash" } : undefined)
    try {
      const renamed = await ask(w.op.cookie, "PATCH", `/api/human-notes/${id}`, { title: "After" })
      expect(renamed.status, renamed.text).toBe(503)
    } finally {
      delete faults.dies
    }
  })
})

/** Every route on one note, with a body that would be taken from somebody let in. */
const ON_A_NOTE: Array<[string, string, unknown?]> = [
  ["GET", ""], ["PATCH", "", { title: "x" }], ["PATCH", "", { folder: 7 }], ["DELETE", ""], ["DELETE", "?forever=1"],
  ["POST", "/restore"], ["PUT", "/access", { locked: true }], ["PUT", "/access", "not an object"],
  ["PUT", "/stops/scribe"], ["DELETE", "/stops/scribe"],
]

describe("who is answered", () => {
  it("answers whoever may not read a note as for one that is not there, to the byte", async () => {
    const id = await make(w.mo.cookie, { title: "Secret" })
    const answer = (reply: BoardReply): unknown => [reply.status, reply.text, reply.header("content-type")]
    for (const [method, tail, body] of ON_A_NOTE) {
      for (const cookie of [w.op.cookie, w.eve.cookie]) {
        const real = await ask(cookie, method, `/api/human-notes/${id}${tail}`, body)
        const none = await ask(cookie, method, `/api/human-notes/${UNKNOWN}${tail}`, body)
        expect(answer(real), `${method} ${tail}`).toEqual(answer(none))
        expect(real.status).toBe(404)
      }
    }
    expect(row(id)).toMatchObject({ title: "Secret", deleted_at: null, locked: 0 })
    expect(count("human_note_stops", id)).toBe(0)
  })

  it("answers no chat, not the gateway's token and not another page", async () => {
    const id = await make(w.op.cookie, { title: "Kingfisher" })
    const identity = await import("../../../mcp/identity.js")
    const session = (await import("../../../sessions/registry.js")).createSession(
      { engine: "claude", source: "web", sourceRef: "web:routes", employee: "alice" } as never).id
    const callers: Record<string, Record<string, string>> = {
      "the gateway's token": { authorization: "Bearer test-gateway-token" },
      "a chat": {
        cookie: w.op.cookie, [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: session,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session),
      },
      "another origin's page": { cookie: w.op.cookie, "sec-fetch-site": "same-site" },
    }
    for (const [caller, headers] of Object.entries(callers)) {
      for (const [method, url] of [["GET", "/api/human-notes"], ["POST", "/api/human-notes"], ["GET", `/api/human-notes/${id}`], ["DELETE", `/api/human-notes/${id}`]]) {
        const reply = await w.h.request(method!, url!, { headers, bearer: caller === "the gateway's token" })
        expect([reply.status, reply.body], `${caller}: ${method} ${url}`).toEqual([404, { error: "Not found" }])
      }
      // The search of everything asks who is there as the routes do.
      const searched = await w.h.request("GET", "/api/search/global?q=Kingfisher&scope=note", { headers, bearer: caller === "the gateway's token" })
      expect([searched.status, searched.body.results], `${caller}: search`).toEqual([200, []])
    }
    expect((await ask(w.op.cookie, "GET", "/api/search/global?q=Kingfisher&scope=note")).body.results).toMatchObject([{ id }])
    expect(row(id).deleted_at).toBeNull()
  })

  it("answers nothing while Notes is off", async () => {
    const context = w.h.context
    const config = context.getConfig()
    context.getConfig = () => ({ ...config, gateway: { ...config.gateway, notesEnabled: false } })
    try {
      expect((await ask(w.op.cookie, "GET", "/api/human-notes")).status).toBe(404)
      expect((await ask(w.mo.cookie, "GET", "/api/human-notes")).status).toBe(404)
      expect((await ask(w.mo.cookie, "GET", "/api/features")).body.notesEnabled).toBe(false)
    } finally {
      context.getConfig = () => config
    }
    expect((await ask(w.mo.cookie, "GET", "/api/features")).body.notesEnabled).toBe(true)
  })
})

describe("locking, and opening to agents", () => {
  it("is the owner's, and opening is an instance owner's alone", async () => {
    const id = await make(w.eve.cookie)
    share(id, w.moSlot, "edit")
    expect((await ask(w.mo.cookie, "PUT", `/api/human-notes/${id}/access`, { locked: true })).status).toBe(403)
    const set = await ask(w.eve.cookie, "PUT", `/api/human-notes/${id}/access`, { locked: true, openToCompany: true, departments: ["sealed"] })
    expect(set.status, set.text).toBe(200)
    expect(set.body.note).toMatchObject({ locked: true, closedToAgents: false })
    expect((await ask(w.eve.cookie, "GET", `/api/human-notes/${id}`)).body.departments).toEqual(["sealed"])
    expect((await ask(w.eve.cookie, "PUT", `/api/human-notes/${id}/access`, { locked: false, departments: [] })).body.note.locked).toBe(false)
    for (const body of [{ departments: ["ops"] }, { departments: "sealed" }, { locked: "yes" }, { openToCompany: 1 }]) {
      expect((await ask(w.eve.cookie, "PUT", `/api/human-notes/${id}/access`, body)).status, JSON.stringify(body)).toBe(400)
    }

    // A board member's own note: they lock it, and do not open it.
    const theirs = await make(w.mo.cookie)
    expect((await ask(w.mo.cookie, "PUT", `/api/human-notes/${theirs}/access`, { locked: true })).status).toBe(200)
    for (const body of [{ openToCompany: true }, { departments: ["sealed"] }, { locked: false, openToCompany: true }]) {
      expect((await ask(w.mo.cookie, "PUT", `/api/human-notes/${theirs}/access`, body)).status, JSON.stringify(body)).toBe(403)
    }
    expect(row(theirs)).toMatchObject({ locked: 1, open_to_company: 0 })
    expect(count("human_note_departments", theirs)).toBe(0)
  })
})

describe("stopping an agent", () => {
  it("is for whoever may edit, and takes a chat with no agent's name too", async () => {
    const id = await make(w.op.cookie)
    share(id, w.moSlot, "read")
    expect((await ask(w.mo.cookie, "PUT", `/api/human-notes/${id}/stops/scribe`)).status).toBe(403)
    share(id, w.moSlot, "edit")
    const stopped = await ask(w.mo.cookie, "PUT", `/api/human-notes/${id}/stops/scribe`)
    expect(stopped.body.stopped).toMatchObject([{ employee: "scribe", by: "Pat Member" }])
    await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/stops/${encodeURIComponent(access.UNNAMED_AGENT)}`)
    expect((await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).body.stopped.map((stop: any) => stop.employee))
      .toEqual([access.UNNAMED_AGENT, "scribe"])
    expect((await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/stops/${encodeURIComponent("@operator")}`)).status).toBe(400)
    const back = await ask(w.mo.cookie, "DELETE", `/api/human-notes/${id}/stops/scribe`)
    expect(back.body.stopped).toMatchObject([{ employee: access.UNNAMED_AGENT }])
  })

  it("leaves a stopped chat able to read the note and not to change it", async () => {
    const id = await make(w.op.cookie)
    const registry = await import("../../../sessions/registry.js")
    const chat = (employee: string | undefined) => ({
      kind: "session" as const, employee: employee ?? null,
      sessionId: registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${employee ?? "none"}-${id}`, employee, noteBehind: ["@operator"] } as never).id,
    })
    const [named, unnamed] = [chat("alice"), chat(undefined)]
    expect([access.noteAccess(w.h.db, named, id), access.noteAccess(w.h.db, unnamed, id)]).toEqual(["edit", "edit"])
    await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/stops/${encodeURIComponent(access.UNNAMED_AGENT)}`)
    expect([access.noteAccess(w.h.db, named, id), access.noteAccess(w.h.db, unnamed, id)]).toEqual(["edit", "read"])
    await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/stops/alice`)
    expect(access.noteAccess(w.h.db, named, id)).toBe("read")
  })
})

describe("deleting, restoring and purging", () => {
  it("keeps a deleted note to its owner until it is restored", async () => {
    const id = await make(w.op.cookie, { title: "Draft" })
    share(id, w.moSlot, "edit")
    expect((await ask(w.mo.cookie, "DELETE", `/api/human-notes/${id}`)).status).toBe(403)
    const deleted = await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    expect(deleted.body.note.deletedAt).toBeTruthy()
    expect((await inList(w.op.cookie, id))!.deletedAt).toBeTruthy()
    expect(await inList(w.mo.cookie, id)).toBeUndefined()
    expect((await ask(w.mo.cookie, "GET", `/api/human-notes/${id}`)).status).toBe(404)
    for (const [method, tail, body] of [["PATCH", "", { title: "x" }], ["PUT", "/access", { locked: true }], ["PUT", "/stops/scribe"]] as const) {
      expect((await ask(w.op.cookie, method, `/api/human-notes/${id}${tail}`, body)).status, `${method} ${tail}`).toBe(409)
    }
    const restored = await ask(w.op.cookie, "POST", `/api/human-notes/${id}/restore`)
    expect(restored.body.note.deletedAt).toBeNull()
    expect(await inList(w.mo.cookie, id)).toMatchObject({ role: "editor", title: "Draft" })
  })

  it("deletes for good only what is in Deleted", async () => {
    const id = await make(w.op.cookie, { title: "Kept" })
    const forever = () => ask(w.op.cookie, "DELETE", `/api/human-notes/${id}?forever=1`)
    expect((await forever()).status).toBe(409)
    // As from a page still showing it in Deleted after it was restored elsewhere.
    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    await ask(w.op.cookie, "POST", `/api/human-notes/${id}/restore`)
    expect((await forever()).status).toBe(409)
    expect(row(id)).toMatchObject({ title: "Kept", deleted_at: null, purged_at: null })
  })

  it("leaves of a purged note its row and people, and nothing it held, under an id that never opens again", async () => {
    const id = await make(w.op.cookie, { title: "Zebra", folder: "Zoo" })
    share(id, w.moSlot, "read")
    await write(id, (doc) => void paragraph(doc).insert(0, "stripes"))
    const bytes = Buffer.from("a file of the zebra")
    const form = new FormData()
    form.set("file", new Blob([new Uint8Array(bytes)]), "zebra.txt")
    const source = createHash("sha256").update(bytes).digest("base64url")
    expect((await w.h.request("POST", `/api/human-notes/${id}/files`, { cookie: w.op.cookie, rawBody: form })).status).toBe(201)
    await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/stops/scribe`)
    w.h.db.prepare("INSERT OR IGNORE INTO human_note_docs (note_id, state) VALUES (?, x'00')").run(id)
    w.h.db.prepare("INSERT OR IGNORE INTO human_note_sources (note_id, sha256, present) VALUES (?, 'zebra', 1)").run(id)
    for (const [table, columns] of [
      ["human_note_reads", "revision, blocks, at) VALUES (?, 'r', '[]', 'then'"],
      ["human_note_departments", "department) VALUES (?, 'zoo'"],
      ["human_note_unplaced", "id, person, text, typist_known, at) VALUES (?, 'zebra', '@operator', 'stripes', 1, 'then'"],
      ["human_note_replaced", "at, part, data) VALUES (?, 'then', 0, x'00'"],
      ["human_note_copies", "note_id) VALUES (?"],
    ]) w.h.db.prepare(`INSERT INTO ${table} (${columns.startsWith("note_id") ? "" : "note_id, "}${columns})`).run(id)
    w.h.db.prepare("INSERT INTO human_note_app_starts (note_id, person, app, path, at) VALUES (?, '@operator', 'zoo', '/a', 'then')").run(id)
    // Every table that keeps something by note is either emptied here or named as kept: a new one fails until it is.
    const byNote = w.h.db.prepare(`SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) p
      WHERE m.type = 'table' AND m.name LIKE 'human\\_note%' ESCAPE '\\' AND p.name = 'note_id' ORDER BY m.name`).pluck().all()
    const emptied = ["app_starts", "changes", "copies", "departments", "docs", "files", "reads", "records", "replaced", "sources", "stops",
      "unplaced", "updates", "uploads", "versions"].map((name) => `human_note_${name}`)
    expect(byNote).toEqual([...emptied, "human_note_people"].sort())
    for (const table of emptied) expect(count(table, id), table).toBeGreaterThan(0)

    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    expect((await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}?forever=1`)).body).toEqual({ status: "purged" })
    expect(row(id)).toMatchObject({ title: "", folder: "", owner: "@operator", has_canvas: 0 })
    expect(row(id).purged_at).toBeTruthy()
    expect(count("human_note_people", id)).toBe(1)
    for (const table of emptied) expect(count(table, id), table).toBe(0)
    expect(w.h.db.prepare("SELECT count(*) FROM human_notes_fts WHERE human_notes_fts MATCH 'stripes OR Zebra'").pluck().get()).toBe(0)
    expect(fs.existsSync(path.join(w.h.home, "human-notes", id))).toBe(false)
    expect(() => w.h.context.humanNotes!.open(id)).toThrow()
    for (const cookie of [w.op.cookie, w.mo.cookie]) {
      expect(await inList(cookie, id)).toBeUndefined()
      expect((await ask(cookie, "GET", `/api/human-notes/${id}`)).status).toBe(404)
      expect((await ask(cookie, "GET", `/api/human-notes/${id}/files/${source}`)).status).toBe(404)
    }
    expect((await ask(w.op.cookie, "POST", `/api/human-notes/${id}/restore`)).status).toBe(404)
  })

  it("takes the history of a purged note where no live note has been opened", async () => {
    const id = await make(w.op.cookie, { title: "Unopened" })
    await write(id, (doc) => void paragraph(doc).insert(0, "words"))
    await vi.waitFor(() => expect(count("human_note_records", id)).toBeGreaterThan(0))

    purging.purgeNote({ db: w.h.db, home: w.h.home, notes: undefined }, id)

    for (const table of ["human_note_records", "human_note_changes", "human_note_versions"]) expect(count(table, id), table).toBe(0)
  })

  it("purges by itself what was deleted 30 days ago, and nothing sooner", async () => {
    const [old, recent, live] = [await make(w.op.cookie), await make(w.op.cookie), await make(w.op.cookie)]
    share(old, w.moSlot, "read")
    for (const id of [old, recent]) await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    const when = (days: number) => new Date(Date.now() - days * DAY).toISOString()
    w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(when(30.1), old)
    w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(when(29.9), recent)
    const purged = purging.purgeExpiredNotes({ db: w.h.db, home: w.h.home, notes: w.h.context.humanNotes })
    // Whoever it was shared with was told it had gone when it was deleted, so is not told again.
    expect(purged).toEqual([{ id: old, had: ["@operator"] }])
    expect(row(recent).purged_at).toBeNull()
    expect(row(live).deleted_at).toBeNull()
  })

  it("purges the others when one cannot be purged", async () => {
    const [stuck, other] = [await make(w.op.cookie), await make(w.op.cookie)]
    for (const id of [stuck, other]) await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id IN (?, ?)").run(new Date(Date.now() - 31 * DAY).toISOString(), stuck, other)
    w.h.db.exec(`CREATE TRIGGER stuck_note BEFORE UPDATE OF purged_at ON human_notes WHEN OLD.id = '${stuck}' BEGIN SELECT RAISE(ABORT, 'stuck'); END`)
    try {
      const purged = purging.purgeExpiredNotes({ db: w.h.db, home: w.h.home, notes: w.h.context.humanNotes })
      expect(purged.map((one) => one.id)).toEqual([other])
      expect(row(stuck).purged_at).toBeNull()
    } finally {
      w.h.db.exec("DROP TRIGGER stuck_note")
    }
  })
})

describe("who hears that a note changed", () => {
  /** What a signed-in person's socket is sent of everything broadcast since, on the operator's feed or a member's. */
  function hearing(since: number) {
    const sent = w.h.broadcasts.slice(since).filter((one) => one.event === "human-notes:changed")
    return (slots: string[]): string[] => sent.flatMap(({ event, payload }) => {
      const frame = feed.privateFrameFilter(w.h.db, event, payload)!({ kind: "person", slots })
      return frame ? [`${(frame.payload as any).action} ${(frame.payload as any).id}`] : []
    })
  }

  /** A board member's socket, as the gateway holds it. */
  function memberSocket(): { sent: string[]; close(): void } {
    const sent: string[] = []
    const socket = { readyState: 1, close: () => {}, send: (data: string) => void sent.push(data) }
    const session = w.h.db.prepare("SELECT id FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL").pluck().get(w.mo.userId) as string
    w.h.rt.memberSockets.add(socket, session)
    return { sent, close: () => w.h.rt.memberSockets.remove(socket) }
  }

  it("is who may read it, and once the note is gone to them, who had it", async () => {
    const id = await make(w.op.cookie)
    share(id, w.moSlot, "read")
    const member = memberSocket()
    const since = w.h.broadcasts.length
    await ask(w.op.cookie, "PATCH", `/api/human-notes/${id}`, { title: "Quokka" })
    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    const heard = hearing(since)
    expect(heard(["@operator"])).toContain(`deleted ${id}`)
    expect(heard([w.moSlot])).toContain(`gone ${id}`)
    expect(heard([w.moSlot])).not.toContain(`deleted ${id}`)
    expect(heard([w.eve.slot])).toEqual([])
    const frames = member.sent.map((data) => JSON.parse(data))
    member.close()
    expect(frames.map((frame) => frame.payload)).toContainEqual({ id, action: "gone" })
    // Only the id and what happened: never whom else it was for.
    for (const frame of frames) expect(Object.keys(frame.payload).sort()).toEqual(["action", "id"])
    // Deleting it for good tells its owner, and nobody who was told at the delete.
    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}?forever=1`)
    expect(hearing(since)(["@operator"])).toContain(`gone ${id}`)
    expect(hearing(since)([w.moSlot]).filter((one) => one === `gone ${id}`)).toHaveLength(1)
  })

  it("tells a board member nothing of a note they cannot read", async () => {
    const member = memberSocket()
    const id = await make(w.op.cookie)
    await ask(w.op.cookie, "PATCH", `/api/human-notes/${id}`, { title: "Private" })
    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)
    await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}?forever=1`)
    member.close()
    expect(member.sent).toEqual([])
  })

  it("tells of words written in the note, once a list would show them", async () => {
    const id = await make(w.op.cookie)
    const since = w.h.broadcasts.length
    await write(id, (doc) => void paragraph(doc).insert(0, "wombat"))
    expect(hearing(since)(["@operator"])).toContain(`updated ${id}`)
  })
})

describe("a long list", () => {
  it("answers somebody with 2,000 notes in under 100 ms", async () => {
    const at = new Date().toISOString()
    const note = w.h.db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by)
      VALUES (?, ?, ?, 'Many', 0, 0, ?, ?, ?)`)
    const words = w.h.db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)")
    const owner = w.eve.slot
    w.h.db.transaction(() => {
      for (let n = 0; n < 2000; n++) {
        const made = note.run(`many${String(n).padStart(12, "0")}`, owner, `Note ${n}`, at, at, owner)
        words.run(made.lastInsertRowid, `Note ${n}`, "A line of words that a list shows the start of. ".repeat(40))
      }
    })()
    // Processor time, which a busy machine does not stretch as it does the clock.
    const times: number[] = []
    // A try that other work on the machine slowed says nothing, so up to twenty are made for one that it did not.
    while (times.length < 20 && !(times.at(-1)! < 100)) {
      const from = process.cpuUsage()
      const list = await ask(w.eve.cookie, "GET", "/api/human-notes")
      const { user, system } = process.cpuUsage(from)
      times.push((user + system) / 1000)
      expect(list.body.notes.length).toBeGreaterThanOrEqual(2000)
    }
    expect(Math.min(...times)).toBeLessThan(100)
  })
})

describe("a link to another note", () => {
  const OTHER = "n888888888888888"
  const LINKED = `See [](/notes/people/${OTHER} "note") first`

  /** A note whose first line is a link with no words of its own. */
  async function linking(there = OTHER): Promise<string> {
    const id = await make(w.op.cookie)
    await write(id, (doc) => {
      const line = paragraph(doc)
      line.insert(0, "See ")
      line.insert(4, " ", { link: `/notes/people/${there}` })
      line.insert(5, " first", { link: null })
    })
    return id
  }
  const markdownOf = async (id: string): Promise<string> => (await ask(w.op.cookie, "GET", `/api/human-notes/${id}`)).body.markdown

  it("is in a copy of the note", async () => {
    const copy = await ask(w.op.cookie, "POST", `/api/human-notes/${await linking()}/copy`)
    expect(copy.status, copy.text).toBe(201)
    expect(await markdownOf(copy.body.note.id)).toContain(LINKED)
  })

  it("comes back with a version that had it", async () => {
    const id = await linking()
    // A version is kept before a change only where the last is ten minutes old, which a held note remembers.
    w.h.context.humanNotes!.discard(id)
    w.h.db.prepare("UPDATE human_note_versions SET at = ? WHERE note_id = ?").run(new Date(Date.now() - DAY).toISOString(), id)
    await write(id, (doc) => {
      const line = paragraph(doc)
      line.delete(0, line.length)
      line.insert(0, "Gone")
    })
    expect(await markdownOf(id)).not.toContain(OTHER)
    const { versions } = (await ask(w.op.cookie, "GET", `/api/human-notes/${id}/versions`)).body
    const restored = await ask(w.op.cookie, "POST", `/api/human-notes/${id}/versions/${versions[0].id}/restore`)
    expect(restored.status, restored.text).toBe(200)
    expect(await markdownOf(id)).toContain(LINKED)
  })

  it.each([
    ["is not shared with the reader", async (_there: string) => {}],
    ["was shared with the reader and taken back", async (there: string) => {
      share(there, w.moSlot, "read")
      expect(await inList(w.mo.cookie, there)).toMatchObject({ title: "Their diary" })
      w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(there)
    }],
    ["has been deleted", async (there: string) => {
      share(there, w.moSlot, "read")
      expect((await ask(w.op.cookie, "DELETE", `/api/human-notes/${there}`)).status).toBe(200)
    }],
  ])("tells a reader nothing of the other note where it %s", async (_how, change) => {
    const there = await make(w.op.cookie, { title: "Their diary" })
    const from = await linking(there)
    share(from, w.moSlot, "read")
    await change(there)

    const drawn = await ask(w.mo.cookie, "GET", `/api/human-notes/${from}`)
    const other = await ask(w.mo.cookie, "GET", `/api/human-notes/${there}`)
    const never = await ask(w.mo.cookie, "GET", `/api/human-notes/${UNKNOWN}`)

    expect(drawn.body.markdown).toContain(`See [](/notes/people/${there} "note") first`)
    expect(JSON.stringify([drawn.body, await listOf(w.mo.cookie)])).not.toContain("Their diary")
    // Answered as a note that was never there is.
    expect([other.status, other.body]).toEqual([never.status, never.body])
    expect(never.status).toBe(404)
  })

  it("names the agents' note it was made from only to somebody who may open agents' notes", async () => {
    const id = await make(w.op.cookie)
    share(id, w.eve.slot, "read")
    share(id, w.moSlot, "read")
    const got = async (cookie: string) => {
      const reply = await ask(cookie, "GET", `/api/human-notes/${id}`)
      expect(reply.status, reply.text).toBe(200)
      return reply.body
    }
    expect(await got(w.op.cookie)).not.toHaveProperty("madeFrom")

    w.h.db.prepare("UPDATE human_notes SET made_from = 'knowledge/plans/spring.md' WHERE id = ?").run(id)
    // An instance owner reaches agents' notes, and so is told. A board member is given none.
    for (const cookie of [w.op.cookie, w.eve.cookie]) {
      expect((await got(cookie)).madeFrom).toBe("knowledge/plans/spring.md")
      expect((await ask(cookie, "GET", "/api/notes")).status).toBe(200)
    }
    expect(JSON.stringify(await got(w.mo.cookie))).not.toContain("knowledge/plans")
    expect((await ask(w.mo.cookie, "GET", "/api/notes")).status).toBe(403)
  })
})
