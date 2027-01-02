import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Y from "yjs"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { AccessWorld } from "./access-world.js"
import type { Faults, Running } from "./in-process.js"

/**
 * T024 (specs/025-notes-canvas, FR-017, FR-030, FR-032): sharing a note, what whoever it is shared with sees of its
 * history, and the copy they may take, asked on a real gateway with the notes helper run in the test's process.
 */

/** Whether the words of a document can be read. */
const reading = vi.hoisted(() => ({ fails: false }))
vi.mock("../live-words.js", async (original) => {
  const words = await original<typeof import("../live-words.js")>()
  return {
    ...words,
    searchText: (doc: Y.Doc) => {
      if (reading.fails) throw new Error("The words cannot be read")
      return words.searchText(doc)
    },
  }
})

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-share-routes-"))

let w: AccessWorld
let helper: typeof import("./in-process.js")
let blocks: typeof import("./live-world.js")
let access: typeof import("../access.js")
let events: typeof import("../events.js")
let files: typeof import("../files.js")
let purge: typeof import("../purge.js")

const faults: Faults = {}
const helpers: Running[] = []
/** Whoever is not the operator, by account. */
const ids = { op: "", eve: "", mo: "" }

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  helper = await import("./in-process.js")
  blocks = await import("./live-world.js")
  access = await import("../access.js")
  events = await import("../events.js")
  files = await import("../files.js")
  purge = await import("../purge.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db, {
    dies: (message) => faults.dies?.(message),
    sees: (message) => faults.sees?.(message),
    changed: (id) => events.tellNoteChanged(w.h.context.emit, id, "updated"),
  }, helpers)
  const idOf = (email: string): string => w.h.db.prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string
  Object.assign(ids, { op: idOf("olive@example.test"), eve: idOf("eve@example.test"), mo: w.mo.userId })
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const UNKNOWN = "n999999999999999"

const ask = (cookie: string | undefined, method: string, url: string, body?: unknown): Promise<BoardReply> =>
  w.h.request(method, url, { cookie, body, headers: { "sec-fetch-site": "same-origin" } })

const at = (id: string, rest = ""): string => `/api/human-notes/${id}${rest}`

async function make(cookie: string, body: Record<string, unknown> = {}): Promise<string> {
  const made = await ask(cookie, "POST", "/api/human-notes", body)
  expect(made.status, made.text).toBe(201)
  return made.body.note.id
}

async function share(cookie: string, id: string, userId: string, role: "read" | "edit"): Promise<BoardReply> {
  const given = await ask(cookie, "PUT", at(id, `/people/${userId}`), { role })
  expect(given.status, given.text).toBe(200)
  return given
}

async function unshare(cookie: string, id: string, userId: string): Promise<BoardReply> {
  const taken = await ask(cookie, "DELETE", at(id, `/people/${userId}`))
  expect(taken.status, taken.text).toBe(200)
  return taken
}

const drawn = async (cookie: string, id: string): Promise<string> => (await ask(cookie, "GET", at(id))).body.markdown
const changesOf = async (cookie: string, id: string): Promise<Array<Record<string, any>>> =>
  (await ask(cookie, "GET", at(id, "/changes"))).body.changes
const versionsOf = async (cookie: string, id: string): Promise<Array<{ id: string; at: string }>> =>
  (await ask(cookie, "GET", at(id, "/versions"))).body.versions
const rowsOf = (table: string, id: string): Array<Record<string, any>> =>
  w.h.db.prepare(`SELECT * FROM ${table} WHERE note_id = ?`).all(id) as Array<Record<string, any>>

const open = (id: string) => w.h.context.humanNotes!.open(id)

/** A change to a note, by a person or by an agent's chat, as a page or a save makes one. */
async function write(id: string, work: (doc: Y.Doc) => void, by: Parameters<ReturnType<typeof open>["write"]>[0] = { person: "@operator" }) {
  const note = open(id)
  const written = await note.write(by, helper.writing((doc) => ({ result: work(doc) })), () => true)
  await note.recordFiles(by)
  note.release()
  expect(written).toHaveProperty("seq")
}

function paragraph(doc: Y.Doc): Y.Text {
  const block = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:paragraph")!
  return block.get("prop:text") as Y.Text
}

const types = (words: string) => (doc: Y.Doc): void => void paragraph(doc).insert(paragraph(doc).length, words)
const erases = (words: string) => (doc: Y.Doc): void => {
  const text = paragraph(doc)
  text.delete(text.toString().indexOf(words), words.length)
}

const upload = async (cookie: string, id: string, words: string): Promise<string> => {
  const form = new FormData()
  form.set("file", new Blob([words]), `${words}.txt`)
  const added = await w.h.request("POST", at(id, "/files"), { cookie, rawBody: form, headers: { "sec-fetch-site": "same-origin" } })
  expect(added.status, added.text).toBe(201)
  return added.body.file.source
}

/** A block that shows a file, on the page. */
const attaches = (source: string) => (doc: Y.Doc): void => {
  const page = blocks.blocks(doc)
  const parent = [...page.values()].find((one) => one.get("sys:flavour") === "affine:note")!
  const id = `file-${page.size}`
  const block = new Y.Map<unknown>([
    ["sys:id", id], ["sys:flavour", "affine:attachment"], ["sys:version", 1], ["sys:children", new Y.Array()],
    ["prop:sourceId", source],
  ])
  page.set(id, block)
  ;(parent.get("sys:children") as Y.Array<string>).push([id])
}
const detaches = (source: string) => (doc: Y.Doc): void => {
  const page = blocks.blocks(doc)
  const [id] = [...page.entries()].find(([, one]) => one.get("prop:sourceId") === source)!
  const parent = [...page.values()].find((one) => one.get("sys:flavour") === "affine:note")!
  const children = parent.get("sys:children") as Y.Array<string>
  children.delete(children.toArray().indexOf(id), 1)
  page.delete(id)
}

const fileStatus = async (cookie: string, id: string, source: string): Promise<number> =>
  (await ask(cookie, "GET", at(id, `/files/${encodeURIComponent(source)}`))).status

/** The helper cannot load a note until it is let off, so the note is closed to everybody. */
async function close(id: string): Promise<void> {
  faults.dies = (message) => (message.kind === "load" ? { how: "slow" } : undefined)
  helpers.at(-1)!.end("crash")
  const note = open(id)
  for (let i = 0; i < 3; i++) await note.stateVector({ person: "@operator" })
  expect(await note.stateVector({ person: "@operator" })).toEqual({ refused: "closed" })
  note.release()
  faults.dies = undefined
}

/**
 * Holds the first `count` calls of one of a note's methods, each before it is made or once it has answered, until it is
 * let go. What is asked for after them is not held.
 */
function holds(method: "cut" | "read" | "undo" | "restore" | "write" | "recordFiles" | "look", count = 1, when: "before" | "after" = "before") {
  const notes = w.h.context.humanNotes!
  const real = notes.open.bind(notes)
  const gates = Array.from({ length: count }, () => {
    let reach = (): void => {}
    let go = (): void => {}
    const reached = new Promise<void>((resolve) => { reach = resolve })
    const open = new Promise<void>((resolve) => { go = resolve })
    return { reached, reach, open, go }
  })
  let next = 0
  const spy = vi.spyOn(notes, "open").mockImplementation((noteId) => {
    const hold = real(noteId)
    const methods = hold as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
    const made = methods[method]!.bind(hold)
    methods[method] = async (...args) => {
      const gate = gates[next++]
      if (!gate) return made(...args)
      const answer = when === "after" ? await made(...args) : undefined
      gate.reach()
      await gate.open
      return when === "after" ? answer : made(...args)
    }
    return hold
  })
  return { gates, opened: () => spy.mock.calls.length, restore: () => spy.mockRestore() }
}

/** Runs `meanwhile` while what `url` asks of a note waits, and gives the answer. */
async function overtaken(
  method: Parameters<typeof holds>[0], request: () => Promise<BoardReply>, meanwhile: () => unknown, when?: "before" | "after",
): Promise<BoardReply & { opened: number }> {
  const held = holds(method, 1, when)
  try {
    const answer = request()
    await held.gates[0]!.reached
    await meanwhile()
    held.gates[0]!.go()
    return { ...await answer, opened: held.opened() }
  } finally {
    held.restore()
  }
}

const disable = (userId: string): void => void w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(userId)
const enable = (userId: string): void => void w.h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(userId)
const notesThere = (): number => w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get() as number

/** What the feeds would tell these person slots of the events of one note. */
function heard(id: string, slots: () => readonly string[]) {
  const emit = vi.spyOn(w.h.context, "emit")
  return {
    actions: (): string[] => emit.mock.calls.flatMap(([event, payload]) => {
      if (event !== events.HUMAN_NOTES_CHANGED || (payload as { id: string }).id !== id) return []
      return events.noteEventFor(w.h.db, slots(), payload)?.action ?? []
    }),
    done: () => emit.mockRestore(),
  }
}

describe("sharing a note", () => {
  it("gives a person it, changes what they may do without moving where their history starts, and takes it back", async () => {
    const id = await make(w.op.cookie, { title: "Plan" })
    expect((await ask(w.mo.cookie, "GET", at(id))).status).toBe(404)
    const given = await share(w.op.cookie, id, ids.mo, "read")
    expect(given.body.people).toEqual([{ id: ids.mo, name: "Pat Member", role: "read" }])
    expect((await ask(w.mo.cookie, "GET", at(id))).body.note).toMatchObject({ role: "viewer" })
    expect((await ask(w.op.cookie, "GET", at(id))).body.people).toEqual(given.body.people)
    const since = rowsOf("human_note_people", id)[0]!.since

    expect((await share(w.op.cookie, id, ids.mo, "edit")).body.people).toMatchObject([{ role: "edit" }])
    expect(rowsOf("human_note_people", id)).toMatchObject([{ person: w.moSlot, role: "edit", since }])
    // Only the owner is told who else has it.
    expect(Object.keys((await ask(w.mo.cookie, "GET", at(id))).body)).not.toContain("people")

    const mo = heard(id, () => [w.moSlot])
    try {
      expect((await unshare(w.op.cookie, id, ids.mo)).body.people).toEqual([])
      expect(mo.actions()).toEqual(["gone"])
      // Taking back what they no longer have tells them nothing, which would tell them the note is still there.
      await unshare(w.op.cookie, id, ids.mo)
      expect(mo.actions()).toEqual(["gone"])
    } finally {
      mo.done()
    }
    expect((await ask(w.mo.cookie, "GET", at(id))).status).toBe(404)
  })

  it("is the owner's alone, with a role, to somebody else who has an account", async () => {
    const id = await make(w.mo.cookie)
    const to = (cookie: string, userId: string, body: unknown) => ask(cookie, "PUT", at(id, `/people/${userId}`), body)
    for (const body of [{}, { role: "owner" }, { role: 1 }]) expect((await to(w.mo.cookie, ids.op, body)).status).toBe(400)
    expect((await to(w.mo.cookie, "usr_nobody", { role: "read" })).status).toBe(404)
    expect((await to(w.mo.cookie, "@operator", { role: "read" })).status).toBe(404)
    expect((await to(w.mo.cookie, ids.mo, { role: "read" })).status).toBe(409)
    // A note shared with the operator is shared with their account.
    await share(w.mo.cookie, id, ids.op, "edit")
    for (const method of ["PUT", "DELETE"]) {
      expect((await ask(w.op.cookie, method, at(id, `/people/${ids.eve}`), { role: "read" })).status, method).toBe(403)
    }
    expect(rowsOf("human_note_people", id).map((row) => row.person)).toEqual([`user:${ids.op}`])
    // Somebody who may not read it is answered as for no note, whatever they send.
    const hidden = await ask(w.eve.cookie, "PUT", at(id, `/people/${ids.eve}`), { role: "read" })
    expect(hidden).toMatchObject({ status: 404, text: (await ask(w.eve.cookie, "PUT", at(UNKNOWN, `/people/${ids.eve}`), {})).text })
    // The operator owns the operator's notes, by their account too.
    const theirs = await make(w.op.cookie)
    expect((await ask(w.op.cookie, "PUT", at(theirs, `/people/${ids.op}`), { role: "read" })).status).toBe(409)
  })

  const named = (list: Array<{ id: string }>) => list.map((one) => one.id).sort()
  const listOf = (cookie: string | undefined, id: string) => ask(cookie, "GET", at(id, "/people"))
  const offered = async (cookie: string, id: string) => named((await listOf(cookie, id)).body.others)
  const give = (cookie: string, id: string, userId: string, role = "read") => ask(cookie, "PUT", at(id, `/people/${userId}`), { role })

  it("tells the owner alone who has it and who else could, by name and nothing more", async () => {
    const id = await make(w.op.cookie)
    const before = await listOf(w.op.cookie, id)
    expect(before.status, before.text).toBe(200)
    expect(before.body.people).toEqual([])
    // An instance owner picks from every account but their own, by their account too.
    expect(named(before.body.others)).toEqual([ids.eve, ids.mo].sort())
    for (const one of before.body.others) expect(Object.keys(one).sort()).toEqual(["id", "name"])

    await share(w.op.cookie, id, ids.eve, "read")
    const after = (await listOf(w.op.cookie, id)).body
    expect(after.people).toEqual([{ id: ids.eve, name: expect.any(String), role: "read" }])
    expect(named(after.others)).toEqual([ids.mo])

    // Whoever it is shared with is not the owner, and is told neither list.
    const reader = await listOf(w.eve.cookie, id)
    expect(reader.status).toBe(403)
    expect(Object.keys(reader.body)).toEqual(["error"])
    await share(w.op.cookie, id, ids.eve, "edit")
    expect((await listOf(w.eve.cookie, id)).status).toBe(403)

    // An account that is disabled is not offered, and what somebody who has the note may do still changes.
    disable(ids.eve)
    disable(ids.mo)
    try {
      expect(await offered(w.op.cookie, id)).toEqual([])
      expect((await share(w.op.cookie, id, ids.eve, "read")).body.people).toMatchObject([{ id: ids.eve, role: "read" }])
      await unshare(w.op.cookie, id, ids.eve)
    } finally {
      enable(ids.eve)
      enable(ids.mo)
    }
  })

  it("offers a member the people they already see and the operator, and shows no way to any other account", async () => {
    // Nia is on a private board that Mo is not on, with Kit.
    const nia = await w.h.join("nia@example.test", "collaborator", "design", "Nia Sample")
    const kit = await w.h.join("kit@example.test", "collaborator", "design", "Kit Sample")
    w.h.db.prepare("INSERT INTO board_privacy (department, private, changed_by, changed_at) VALUES ('design', 1, '@operator', ?)")
      .run(new Date().toISOString())
    const mine = await make(w.mo.cookie)
    const theirs = await make(nia.cookie)
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.op])
    expect(await offered(nia.cookie, theirs)).toEqual([kit.userId, ids.op].sort())

    // Somebody not offered is answered exactly as somebody who is not there.
    for (const [cookie, id, userId] of [[w.mo.cookie, mine, nia.userId], [w.mo.cookie, mine, ids.eve], [nia.cookie, theirs, w.mo.userId]] as const) {
      const [real, none] = [await give(cookie, id, userId), await give(cookie, id, "usr_nobody")]
      expect(real).toMatchObject({ status: 404, text: none.text })
    }
    expect(rowsOf("human_note_people", mine)).toEqual([])
    expect((await give(nia.cookie, theirs, kit.userId)).status).toBe(200)

    // Somebody who shares a note with a member is offered to them, for as long as they do.
    const evens = await make(w.eve.cookie)
    await share(w.eve.cookie, evens, ids.mo, "read")
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.eve, ids.op].sort())
    // A note in the bin is nobody's shared with them, until it is put back.
    expect((await ask(w.eve.cookie, "DELETE", at(evens))).status).toBe(200)
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.op])
    expect((await give(w.mo.cookie, mine, ids.eve)).status).toBe(404)
    expect((await ask(w.eve.cookie, "POST", at(evens, "/restore"))).status).toBe(200)
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.eve, ids.op].sort())

    await share(w.mo.cookie, mine, ids.eve, "read")
    await unshare(w.eve.cookie, evens, ids.mo)
    // Whoever has the note keeps being somebody whose right can change and be taken back.
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.op])
    expect((await share(w.mo.cookie, mine, ids.eve, "edit")).body.people).toMatchObject([{ id: ids.eve, role: "edit" }])
    await unshare(w.mo.cookie, mine, ids.eve)
    expect((await give(w.mo.cookie, mine, ids.eve)).status).toBe(404)
  })

  it("counts every instance owner as the operator until the account is confirmed, and the chosen one from then on", async () => {
    const mine = await make(w.mo.cookie)
    const evesBefore = await make(w.mo.cookie)
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.op])
    const { confirm, forgetChoice } = await import("../../../accounts/__tests__/operator-world.js")
    forgetChoice(w.h)
    try {
      expect(await offered(w.mo.cookie, mine)).toEqual([ids.eve, ids.op].sort())
      await share(w.mo.cookie, evesBefore, ids.eve, "read")
    } finally {
      const confirmed = await confirm(w.h, w.op)
      expect(confirmed.status, confirmed.text).toBe(200)
    }

    // Confirmed: the other owner is no longer offered, and a pick made from the list as it was is refused.
    expect(await offered(w.mo.cookie, mine)).toEqual([ids.op])
    const late = await give(w.mo.cookie, mine, ids.eve)
    expect(late).toMatchObject({ status: 404, text: (await give(w.mo.cookie, mine, "usr_nobody")).text })
    expect(rowsOf("human_note_people", mine)).toEqual([])
    // What was given before stays, and can still be changed and taken back.
    expect((await share(w.mo.cookie, evesBefore, ids.eve, "edit")).body.people).toMatchObject([{ id: ids.eve, role: "edit" }])
    await unshare(w.mo.cookie, evesBefore, ids.eve)
  })

  it("waits for a note to be put right that cannot be opened, and takes access back from it at once", async () => {
    const id = await make(w.op.cookie)
    await share(w.op.cookie, id, ids.eve, "read")
    await close(id)
    const refused = await ask(w.op.cookie, "PUT", at(id, `/people/${ids.mo}`), { role: "read" })
    expect(refused.status).toBe(422)
    expect(refused.body).toMatchObject({ refused: "closed", error: expect.stringContaining("Restore an earlier version") })
    expect(rowsOf("human_note_people", id).map((row) => row.person)).toEqual([`user:${ids.eve}`])
    await unshare(w.op.cookie, id, ids.eve)
    expect(rowsOf("human_note_people", id)).toEqual([])
  })

  it.each([
    ["taken back", async (id: string): Promise<void> => void await unshare(w.op.cookie, id, ids.mo), 409, []],
    ["asked for again, as less", async (id: string): Promise<void> => void await share(w.op.cookie, id, ids.mo, "read"), 200, [{ role: "read" }]],
    ["overtaken by the note's deletion", async (id: string): Promise<void> => void await ask(w.op.cookie, "DELETE", at(id)), 409, []],
    ["overtaken by the account being disabled", (): void => disable(ids.mo), 409, []],
    ["overtaken by the note changing hands", (id: string): void => void w.h.db.prepare("UPDATE human_notes SET owner = ? WHERE id = ?").run(`user:${ids.eve}`, id), 409, []],
  ] as const)("gives nothing of its own for a share that is %s while it waits for the note", async (_name, meanwhile, status, then) => {
    const id = await make(w.op.cookie)
    const mo = heard(id, () => [w.moSlot])
    try {
      const first = await overtaken("cut", () => ask(w.op.cookie, "PUT", at(id, `/people/${ids.mo}`), { role: "edit" }), () => meanwhile(id))
      expect(first.status, first.text).toBe(status)
      if (status === 409) {
        expect(first.body.error).toContain("was not shared")
        expect(mo.actions()).not.toContain("updated")
      }
      expect(rowsOf("human_note_people", id)).toMatchObject(then)
      expect(rowsOf("human_note_people", id)).toHaveLength(then.length)
    } finally {
      mo.done()
      enable(ids.mo)
    }
  })

  it("leaves the later of two shares of one person to answer, where both wait", async () => {
    const id = await make(w.op.cookie)
    const held = holds("cut", 2)
    try {
      const to = (role: string) => ask(w.op.cookie, "PUT", at(id, `/people/${ids.mo}`), { role })
      const first = to("edit")
      await held.gates[0]!.reached
      const second = to("read")
      await held.gates[1]!.reached
      held.gates[0]!.go()
      expect((await first).status).toBe(200)
      expect(rowsOf("human_note_people", id)).toEqual([])
      held.gates[1]!.go()
      expect((await second).status).toBe(200)
      expect(rowsOf("human_note_people", id)).toMatchObject([{ role: "read" }])
    } finally {
      held.restore()
    }
  })

  it("does not give it to an account that is disabled", async () => {
    const id = await make(w.op.cookie)
    disable(ids.mo)
    try {
      expect((await ask(w.op.cookie, "PUT", at(id, `/people/${ids.mo}`), { role: "read" })).status).toBe(404)
      expect(rowsOf("human_note_people", id)).toEqual([])
    } finally {
      enable(ids.mo)
    }
  })

  it("tells two of one name apart for an instance owner by email, and says nothing under a name that is one of a kind", async () => {
    const one = await w.h.join("sam.one@example.test", "collaborator", "design", "Sam Twice")
    const two = await w.h.join("sam.two@example.test", "collaborator", "design", "sam TWICE")
    const id = await make(w.op.cookie)
    const sent = (await listOf(w.op.cookie, id)).body.others as Array<{ id: string; hint?: string; alike?: true }>
    const of = (userId: string) => sent.find((other) => other.id === userId)
    expect([of(one.userId), of(two.userId)]).toMatchObject([{ hint: "sam.one@example.test" }, { hint: "sam.two@example.test" }])
    for (const other of sent.filter((each) => ![one.userId, two.userId].includes(each.id))) expect(Object.keys(other).sort()).toEqual(["id", "name"])

    // The same of whoever has the note already, beside whoever is still offered.
    await share(w.op.cookie, id, one.userId, "read")
    const after = (await listOf(w.op.cookie, id)).body
    expect(after.people).toMatchObject([{ id: one.userId, hint: "sam.one@example.test" }])
    expect(after.others.find((other: { id: string }) => other.id === two.userId)).toMatchObject({ hint: "sam.two@example.test" })
  })

  it("counts two names as one where they look the same, however they were typed", async () => {
    // Two kinds of space, two spaces, something unseen, and one letter stored as one character or two.
    const pairs = [
      ["Noa Space", "Noa  Space"], ["Ira Gap", "Ira\u00a0Gap"], ["Uma Unseen", "Uma Un\u200bseen"], ["Ren\u00e9e", "Rene\u0301e"],
    ] as const
    const accounts: string[] = []
    for (const [at, pair] of pairs.entries()) {
      for (const [of, name] of pair.entries()) accounts.push((await w.h.join(`look${at}${of}@example.test`, "collaborator", "design", name)).userId)
    }
    const id = await make(w.op.cookie)
    const sent = (await listOf(w.op.cookie, id)).body.others as Array<{ id: string; hint?: string }>
    expect(accounts.filter((userId) => !sent.find((one) => one.id === userId)?.hint)).toEqual([])
  })

  it("tells a member apart only by what they can see already, and offers neither where that is the same", async () => {
    const join = (email: string, board: string, name: string) => w.h.join(email, "collaborator", board, name)
    // Rae is on ops and design. Sealed is a board Rae is not on.
    const rae = await join("rae@example.test", "ops", "Rae Reader")
    await join("rae@example.test", "design", "Rae Reader")
    const onOps = await join("kim.ops@example.test", "ops", "Kim Both")
    await join("kim.ops@example.test", "sealed", "Kim Both")
    const onDesign = await join("kim.design@example.test", "design", "Kim Both")
    const twin = await join("lee.one@example.test", "design", "Lee Twin")
    const other = await join("lee.two@example.test", "design", "lee twin ")
    // The operator is on no board of Rae's, and a member has the same name. So does another owner, who shares a note with Rae.
    const namesake = await join("olive.too@example.test", "ops", "Olive")
    const eveToo = await join("eve.too@example.test", "ops", "Eve")
    const evens = await make(w.eve.cookie)
    await share(w.eve.cookie, evens, rae.userId, "read")

    const id = await make(rae.cookie)
    const reply = await listOf(rae.cookie, id)
    const line = (userId: string) => {
      const { hint, alike } = (reply.body.others as Array<{ id: string; hint?: string; alike?: true }>).find((one) => one.id === userId)!
      return alike ? [hint, alike] : [hint]
    }
    expect(line(onOps.userId)).toEqual(["on ops"])
    expect(line(onDesign.userId)).toEqual(["on design"])
    expect(line(namesake.userId)).toEqual(["on ops"])
    expect(line(ids.op)).toEqual(["owner of this workspace"])
    expect(line(eveToo.userId)).toEqual(["on ops"])
    expect(line(ids.eve)).toEqual(["shares a note with you"])
    expect([line(twin.userId), line(other.userId)]).toEqual([["on design", true], ["on design", true]])
    // Read from the answer itself: no email, and no board but theirs.
    expect(reply.text).not.toContain("@")
    expect(reply.text).not.toContain("sealed")

    const refused = await give(rae.cookie, id, twin.userId)
    expect(refused.status).toBe(409)
    expect(refused.body.error).toContain("same name and boards")
    expect(rowsOf("human_note_people", id)).toEqual([])
    // Whoever has the note already keeps being somebody whose right can change and be taken back, alike or not.
    const theirs = await make(w.op.cookie)
    await share(w.op.cookie, theirs, rae.userId, "edit")
    await share(rae.cookie, id, onOps.userId, "read")
    w.h.db.prepare("UPDATE users SET display_name = 'Lee Twin' WHERE id = ?").run(onOps.userId)
    expect((await share(rae.cookie, id, onOps.userId, "edit")).body.people).toMatchObject([{ id: onOps.userId, role: "edit" }])
    const listed = await listOf(rae.cookie, id)
    expect(listed.body.people).toMatchObject([{ id: onOps.userId, name: "Lee Twin", hint: "on ops" }])
    expect(listed.text).not.toContain("@")
    await unshare(rae.cookie, id, onOps.userId)
  })
})

describe("what somebody who is given a note again sees of it", () => {
  it("is nothing of what was removed before then, in the note, its changes, versions, files and a copy", async () => {
    const id = await make(w.op.cookie, { title: "Notes" })
    await write(id, types("kept. "))
    await share(w.op.cookie, id, ids.mo, "edit")
    const first = await changesOf(w.mo.cookie, id)
    expect(first).toEqual([])
    await write(id, types("between-one. "))
    await unshare(w.op.cookie, id, ids.mo)

    await write(id, types("between-two. "))
    const file = await upload(w.op.cookie, id, "hidden-file")
    await write(id, attaches(file))
    // Somebody else is given the note now, which keeps a version that holds all of it.
    await share(w.op.cookie, id, ids.eve, "read")
    const ownersView = await versionsOf(w.op.cookie, id)
    await write(id, erases("between-one. "))
    await write(id, erases("between-two. "))
    await write(id, detaches(file))
    await share(w.op.cookie, id, ids.mo, "edit")

    expect(await drawn(w.mo.cookie, id)).toContain("kept.")
    expect(await drawn(w.mo.cookie, id)).not.toContain("between")
    expect(await changesOf(w.mo.cookie, id)).toEqual([])
    const versions = await versionsOf(w.mo.cookie, id)
    expect(versions).toHaveLength(1)
    const older = (await versionsOf(w.op.cookie, id)).filter((one) => one.id !== versions[0]!.id)
    expect(older.length).toBeGreaterThanOrEqual(ownersView.length)
    const unknown = (await ask(w.mo.cookie, "POST", at(id, "/versions/nothing/restore"))).text
    for (const version of older) {
      expect(await ask(w.mo.cookie, "POST", at(id, `/versions/${version.id}/restore`))).toMatchObject({ status: 404, text: unknown })
    }
    for (const change of await changesOf(w.op.cookie, id)) {
      expect((await ask(w.mo.cookie, "POST", at(id, `/changes/${change.id}/undo`))).status).toBe(404)
    }
    expect(await fileStatus(w.op.cookie, id, file)).toBe(200)
    expect(await fileStatus(w.mo.cookie, id, file)).toBe(404)
    // Restoring the one version they see brings nothing back either.
    expect((await ask(w.mo.cookie, "POST", at(id, `/versions/${versions[0]!.id}/restore`))).status).toBe(200)
    expect(await drawn(w.mo.cookie, id)).not.toContain("between")

    const copied = await ask(w.mo.cookie, "POST", at(id, "/copy"))
    expect(copied.status, copied.text).toBe(201)
    const copy = copied.body.note.id
    expect(await drawn(w.mo.cookie, copy)).not.toContain("between")
    expect(await fileStatus(w.mo.cookie, copy, file)).toBe(404)
    const stored = [...rowsOf("human_note_docs", copy), ...rowsOf("human_note_updates", copy)]
    expect(Buffer.concat(stored.map((row) => (row.state ?? row.data) as Buffer)).toString("latin1")).not.toContain("between")
  })

  it("starts its versions no earlier than the share, whatever the clock has done", async () => {
    const id = await make(w.op.cookie)
    await write(id, types("removed-later. "))
    await share(w.op.cookie, id, ids.eve, "read")
    // A version from a clock that has since been put back.
    const ahead = new Date(Date.now() + 60 * 60_000).toISOString()
    w.h.db.prepare("UPDATE human_note_versions SET at = ? WHERE note_id = ?").run(ahead, id)
    await write(id, erases("removed-later. "))
    await share(w.op.cookie, id, ids.mo, "read")
    const since = rowsOf("human_note_people", id).find((row) => row.person === w.moSlot)!.since as string
    expect(since > ahead).toBe(true)
  })
})

describe("a note's changes and versions", () => {
  it("names who made each, and a chat only to somebody who may open it", async () => {
    const id = await make(w.op.cookie)
    await share(w.op.cookie, id, ids.mo, "read")
    const registry = await import("../../../sessions/registry.js")
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${id}`, employee: "alice", noteBehind: ["@operator"] } as never).id
    await write(id, types("by me. "))
    await write(id, types("by an agent. "), { agent: "alice", sessionId: chat })

    const owners = await changesOf(w.op.cookie, id)
    // Made by the operator's account, then written as the slot, then by the agent.
    expect(owners.map((change) => [change.by, change.agent])).toEqual([["olive", false], ["Operator", false], ["alice", true]])
    expect(owners.map((change) => change.sessionId)).toEqual([undefined, undefined, chat])
    // Told by the account, not by the name: nobody else's is ever the reader's.
    expect(owners.map((change) => change.you)).toEqual([true, true, undefined])
    const theirs = await changesOf(w.mo.cookie, id)
    expect(theirs.map((change) => change.you)).toEqual([undefined, undefined])
    await share(w.op.cookie, id, ids.mo, "edit")
    await write(id, types("by mo. "), { person: w.moSlot })
    expect((await changesOf(w.mo.cookie, id)).at(-1)!.you).toBe(true)
    expect((await changesOf(w.op.cookie, id)).at(-1)!.you).toBeUndefined()
    expect(theirs.map((change) => change.by)).toEqual(["Operator", "alice"])
    expect(theirs.map((change) => "sessionId" in change)).toEqual([false, false])
    // With no account confirmed as the operator's, several owners stand for the operator, and what was done as the
    // operator is no one of theirs. The first account's own still is.
    const confirm = (at: string | null): void => void w.h.db.prepare("UPDATE calendar_operator_account SET confirmed_at = ? WHERE id = 1").run(at)
    const confirmed = w.h.db.prepare("SELECT confirmed_at FROM calendar_operator_account WHERE id = 1").pluck().get() as string
    const standing = w.h.db.prepare("SELECT count(*) FROM users WHERE status = 'active' AND instance_role = 'owner'").pluck().get() as number
    expect(standing).toBeGreaterThan(1)
    try {
      confirm(null)
      expect((await changesOf(w.op.cookie, id)).slice(0, 2).map((change) => change.you)).toEqual([true, undefined])
    } finally {
      confirm(confirmed)
    }
  })

  it("does not give a second instance owner the chat of the operator's own agent, or a name for one not recorded", async () => {
    const id = await make(w.op.cookie)
    await share(w.op.cookie, id, ids.eve, "read")
    const registry = await import("../../../sessions/registry.js")
    // The operator's own agent, on the board that is theirs alone.
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${id}`, employee: "aide", noteBehind: ["@operator"] } as never).id
    await write(id, types("by my agent. "), { agent: "aide", sessionId: chat })
    await write(id, types("by whom. "), { sessionId: chat })
    expect((await changesOf(w.op.cookie, id)).slice(-2).map((change) => change.sessionId)).toEqual([chat, chat])
    const theirs = await changesOf(w.eve.cookie, id)
    expect(theirs.map((change) => change.by)).toEqual(["aide", "An agent"])
    expect(theirs.map((change) => "sessionId" in change)).toEqual([false, false])
  })

  it.each([
    ["is made a reader", async (id: string): Promise<void> => void await share(w.op.cookie, id, ids.mo, "read"), 404],
    ["has it taken back and given again", async (id: string): Promise<void> => {
      await unshare(w.op.cookie, id, ids.mo)
      await share(w.op.cookie, id, ids.mo, "edit")
    }, 404],
    ["owns it and sees it deleted", async (id: string): Promise<void> => void await ask(w.op.cookie, "DELETE", at(id)), 404],
  ] as const)("takes nothing back and restores nothing for somebody who %s while it waits", async (name, meanwhile, status) => {
    for (const method of ["undo", "restore"] as const) {
      const id = await make(w.op.cookie)
      await share(w.op.cookie, id, ids.mo, "edit")
      const cookie = name.startsWith("owns") ? w.op.cookie : w.mo.cookie
      await write(id, types("first. "))
      // A version they may see, from after the note was given to them.
      await share(w.op.cookie, id, ids.eve, "read")
      await write(id, types("second. "))
      const url = method === "undo"
        ? `/changes/${(await changesOf(cookie, id)).at(-1)!.id}/undo`
        : `/versions/${(await versionsOf(cookie, id)).at(-1)!.id}/restore`
      const answer = await overtaken(method, () => ask(cookie, "POST", at(id, url)), () => meanwhile(id))
      expect(answer.status, `${method}: ${answer.text}`).toBe(status)
      expect(await drawn(w.op.cookie, id)).toContain("second.")
    }
  })

  it("lets whoever may edit take a change back and restore a version, and nobody else", async () => {
    const id = await make(w.op.cookie)
    await share(w.op.cookie, id, ids.mo, "read")
    await write(id, types("first. "))
    const [change] = (await changesOf(w.mo.cookie, id)).slice(-1)
    const [version] = await versionsOf(w.mo.cookie, id)
    const undo = at(id, `/changes/${change!.id}/undo`)
    const restore = at(id, `/versions/${version!.id}/restore`)
    for (const url of [undo, restore]) expect((await ask(w.mo.cookie, "POST", url)).status).toBe(403)
    for (const url of [undo, restore]) expect((await ask(w.eve.cookie, "POST", url)).status).toBe(404)

    await share(w.op.cookie, id, ids.mo, "edit")
    const undone = await ask(w.mo.cookie, "POST", undo)
    expect(undone.status, undone.text).toBe(200)
    expect(undone.body).toMatchObject({ changeId: expect.any(String), left: [], exact: true })
    expect(await drawn(w.op.cookie, id)).not.toContain("first.")
    const restored = await ask(w.mo.cookie, "POST", restore)
    expect(restored.status, restored.text).toBe(200)
    expect((await ask(w.mo.cookie, "POST", at(id, "/changes/nothing/undo"))).status).toBe(404)
    expect((await ask(w.mo.cookie, "POST", at(id, "/versions/nothing/restore"))).status).toBe(404)

    await ask(w.op.cookie, "DELETE", at(id))
    for (const url of [undo, restore]) expect((await ask(w.op.cookie, "POST", url)).status).toBe(409)
    expect((await ask(w.op.cookie, "GET", at(id, "/changes"))).status).toBe(200)
    expect((await ask(w.mo.cookie, "GET", at(id, "/changes"))).status).toBe(404)
  })

  it.each([
    ["unrecorded", (change: string): void => void w.h.db.prepare("UPDATE human_note_records SET record = x'09', trace = x'09' WHERE change_id = ?").run(change)],
    ["large", (change: string): void => void w.h.db.prepare("UPDATE human_note_records SET size = ? WHERE change_id = ?").run(65 * 1024 * 1024, change)],
  ] as const)("says why a change cannot be taken back (%s), and which version is the way", async (why, spoil) => {
    const id = await make(w.op.cookie)
    await write(id, types("first. "))
    await write(id, types("second. "))
    const [first, second] = (await changesOf(w.op.cookie, id)).slice(-2)
    spoil(why === "large" ? first!.id : second!.id)
    const refused = await ask(w.op.cookie, "POST", at(id, `/changes/${first!.id}/undo`))
    expect(refused.status, refused.text).toBe(409)
    expect(refused.body).toMatchObject({ refused: why, error: expect.any(String) })
    expect(refused.body).toHaveProperty("version")
    if (refused.body.version !== null) {
      expect((await versionsOf(w.op.cookie, id)).map((version) => version.id)).toContain(refused.body.version)
    }
  })
})

describe("looking at an earlier version", () => {
  /** The note's first version, from before `second.` was typed: sharing keeps one. */
  async function twice(): Promise<{ id: string; version: string }> {
    const id = await make(w.op.cookie, { title: "Beans" })
    await write(id, types("first. "))
    await share(w.op.cookie, id, ids.eve, "read")
    const version = (await versionsOf(w.op.cookie, id)).at(-1)!.id
    await write(id, types("second. "))
    return { id, version }
  }
  const look = (cookie: string | undefined, id: string, version: string): Promise<BoardReply> =>
    ask(cookie, "GET", at(id, `/versions/${version}`))

  it("is the title and text as they were, kept by no cache, with nothing of the note changed", async () => {
    const { id, version } = await twice()
    const before = await versionsOf(w.op.cookie, id)
    const seen = await look(w.eve.cookie, id, version)
    expect(seen.status, seen.text).toBe(200)
    expect(seen.header("cache-control")).toBe("no-store")
    expect(seen.body).toEqual({
      id: version, at: before.find((one) => one.id === version)!.at, title: "Beans", markdown: "first.", apps: [],
      canvas: false, omitted: false,
    })
    expect(await drawn(w.op.cookie, id)).toContain("second.")
    expect(await versionsOf(w.op.cookie, id)).toEqual(before)
  })

  it("answers one that is not there, one from before the reader had the note and a note they may not read alike", async () => {
    const { id, version } = await twice()
    await share(w.op.cookie, id, ids.mo, "read")
    const unknown = await look(w.mo.cookie, id, UNKNOWN)
    expect(unknown.status).toBe(404)
    // The version from before mo was given the note.
    for (const reply of [
      await look(w.mo.cookie, id, version),
      await look(w.mo.cookie, UNKNOWN, version),
    ]) expect(reply).toMatchObject({ status: 404, text: unknown.text })
    await unshare(w.op.cookie, id, ids.mo)
    expect(await look(w.mo.cookie, id, version)).toMatchObject({ status: 404, text: unknown.text })
    expect((await look(undefined, id, version)).status).toBe(401)
  })

  it("is not given to somebody who loses the note while the helper draws it", async () => {
    const { id, version } = await twice()
    let drawings = 0
    faults.sees = (message) => {
      if (message.kind !== "draw") return
      drawings++
      w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(id, `user:${ids.eve}`)
    }
    const answer = await look(w.eve.cookie, id, version)
    faults.sees = undefined
    expect([drawings, answer.status]).toEqual([1, 404])
    expect(answer.text).not.toContain("first.")
  })

  it("is not given to somebody who loses the note while it is drawn", async () => {
    const { id, version } = await twice()
    const answer = await overtaken("look", () => look(w.eve.cookie, id, version), async () => void await unshare(w.op.cookie, id, ids.eve))
    expect(answer.status, answer.text).toBe(404)
  })

  it("says what of it the text does not show: a canvas, and a block of a kind it cannot", async () => {
    const id = await make(w.op.cookie)
    await write(id, (doc) => {
      blocks.addBlock(doc, "card", "affine:note", [...blocks.blocks(doc)].find(([, block]) => block.get("sys:flavour") === "affine:page")![0], { "prop:displayMode": "edgeless" })
      blocks.addBlock(doc, "on-card", "affine:paragraph", "card", { "prop:text": new Y.Text("On a card.") })
    })
    await write(id, types("later. "))
    await share(w.op.cookie, id, ids.eve, "read")
    const canvas = (await versionsOf(w.op.cookie, id)).at(-1)!.id
    expect((await look(w.op.cookie, id, canvas)).body).toMatchObject({ canvas: true, omitted: false, markdown: expect.stringContaining("On a card.") })

    await write(id, (doc) => {
      const page = [...blocks.blocks(doc)].find(([, block]) => block.get("sys:flavour") === "affine:note" && block.get("prop:displayMode") !== "edgeless")![0]
      blocks.addBlock(doc, "odd", "affine:bookmark", page)
    })
    await share(w.op.cookie, id, ids.mo, "read")
    const odd = (await versionsOf(w.op.cookie, id)).at(-1)!.id
    expect((await look(w.op.cookie, id, odd)).body).toMatchObject({ canvas: true, omitted: true })
  })

  it("says that one cannot be drawn, and does not give one that ended the helper to it again", async () => {
    const { id, version } = await twice()
    let drawings = 0
    faults.dies = (message) => (message.kind === "draw" ? (drawings++, { how: "cpu" }) : undefined)
    const failed = { id: version, at: expect.any(String), markdown: null, problem: "unreadable" }
    expect((await look(w.op.cookie, id, version)).body).toEqual(failed)
    expect((await look(w.op.cookie, id, version)).body).toEqual(failed)
    expect(drawings).toBe(1)
    faults.dies = undefined
    // The note itself is none the worse, and the version can still be restored.
    expect(await drawn(w.op.cookie, id)).toContain("second.")
    expect((await ask(w.op.cookie, "POST", at(id, `/versions/${version}/restore`))).status).toBe(200)
  })

  it("says the same of bytes that are no version, and draws a note that cannot be opened", async () => {
    const { id, version } = await twice()
    await close(id)
    expect((await look(w.op.cookie, id, version)).body).toMatchObject({ markdown: "first." })
    w.h.db.prepare("UPDATE human_note_versions SET state = x'00ff00ff', parts = NULL WHERE id = ?").run(version)
    expect((await look(w.op.cookie, id, version)).body).toMatchObject({ markdown: null, problem: "unreadable" })
  })
})

describe("copying a note", () => {
  it("makes the reader's own, with what it holds now and its files, and no history", async () => {
    const id = await make(w.op.cookie, { title: "Recipe", folder: "Food" })
    const file = await upload(w.op.cookie, id, "shopping")
    await write(id, types("flour. "))
    await write(id, attaches(file))
    await share(w.op.cookie, id, ids.mo, "read")

    const copied = await ask(w.mo.cookie, "POST", at(id, "/copy"))
    expect(copied.status, copied.text).toBe(201)
    const copy = copied.body.note
    expect(copy).toMatchObject({ title: "Recipe", folder: "", role: "owner", closedToAgents: true, preview: "flour." })
    expect(copy.id).not.toBe(id)
    expect(await fileStatus(w.mo.cookie, copy.id, file)).toBe(200)
    expect(await fileStatus(w.op.cookie, copy.id, file)).toBe(404)
    expect((await ask(w.op.cookie, "GET", at(copy.id))).status).toBe(404)
    expect((await changesOf(w.mo.cookie, copy.id)).map((change) => change.kind)).toEqual(["made"])
    // The copy is its own: a change to one is not a change to the other.
    await write(copy.id, types("eggs."), { person: w.moSlot })
    expect(await drawn(w.op.cookie, id)).not.toContain("eggs.")

    await unshare(w.op.cookie, id, ids.mo)
    expect((await ask(w.mo.cookie, "POST", at(id, "/copy"))).status).toBe(404)
    expect(await fileStatus(w.mo.cookie, copy.id, file)).toBe(200)
  })

  it("is open to agents only where the note was, and then only as the operator's own new notes are", async () => {
    const copyOf = async (cookie: string, id: string): Promise<Record<string, any>> => {
      const copied = await ask(cookie, "POST", at(id, "/copy"))
      expect(copied.status, copied.text).toBe(201)
      return copied.body.note
    }
    const opened = await make(w.op.cookie, { folder: "Work" })
    expect(await copyOf(w.op.cookie, opened)).toMatchObject({ closedToAgents: false, folder: "Work" })
    await ask(w.op.cookie, "PUT", at(opened, "/access"), { openToCompany: false, locked: true })
    expect(await copyOf(w.op.cookie, opened)).toMatchObject({ closedToAgents: true, locked: false })
    await ask(w.op.cookie, "PUT", at(opened, "/access"), { openToCompany: true })
    await share(w.op.cookie, opened, ids.mo, "read")
    const members = await copyOf(w.mo.cookie, opened)
    expect(members).toMatchObject({ closedToAgents: true })
    // Closed in the row too, not only as a member's note never counts as open: it would open if they became an owner.
    expect(w.h.db.prepare("SELECT open_to_company FROM human_notes WHERE id = ?").pluck().get(members.id)).toBe(0)
    // Somebody's closed note does not become one the company's agents read by the operator copying it.
    const theirs = await make(w.mo.cookie)
    await share(w.mo.cookie, theirs, ids.op, "read")
    expect(await copyOf(w.op.cookie, theirs)).toMatchObject({ closedToAgents: true })

    await ask(w.op.cookie, "DELETE", at(opened))
    expect((await ask(w.op.cookie, "POST", at(opened, "/copy"))).status).toBe(409)
  })

  it("leaves nothing of a copy that could not be made", async () => {
    const id = await make(w.op.cookie)
    const file = await upload(w.op.cookie, id, "kept-file")
    await write(id, attaches(file))
    const count = (): number => w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get() as number
    const before = count()
    const folders = fs.readdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "human-notes"))
    const files = w.h.db.prepare("SELECT count(*) FROM human_note_files").pluck().get()
    // The note is read, and the write of it into the new note is not done.
    faults.dies = (message) => (message.kind === "save" ? { how: "killed" } : undefined)
    const refused = await ask(w.op.cookie, "POST", at(id, "/copy"))
    faults.dies = undefined
    expect(refused.status, refused.text).toBe(503)
    expect(count()).toBe(before)
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_files").pluck().get()).toBe(files)
    expect(fs.readdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "human-notes"))).toEqual(folders)
  })
})

describe("a copy that should not be made, or not in full", () => {
  /** A note with a file, which Mo may read. */
  async function shared(): Promise<{ id: string; file: string }> {
    const id = await make(w.op.cookie)
    const file = await upload(w.op.cookie, id, `file-${notesThere()}`)
    await write(id, attaches(file))
    await share(w.op.cookie, id, ids.mo, "read")
    return { id, file }
  }

  it.each([["once it is read", "read", "after"], ["as it is written", "write", "before"]] as const)(
    "leaves nothing where access is taken back %s", async (_name, method, when) => {
      const { id } = await shared()
      const before = notesThere()
      const answer = await overtaken(method, () => ask(w.mo.cookie, "POST", at(id, "/copy")), () => unshare(w.op.cookie, id, ids.mo), when)
      expect(answer.status, answer.text).toBe(404)
      expect(notesThere()).toBe(before)
      // Taken back before anything was made for it, nothing was.
      if (method === "read") expect(answer.opened).toBe(1)
    })

  it("leaves out a file whose bytes are not on the disk", async () => {
    const { id, file } = await shared()
    const other = await upload(w.op.cookie, id, "still-there")
    await write(id, attaches(other))
    const folder = path.join(process.env.HUNDREDFOLD_HOME!, "human-notes", id)
    const gone = fs.readdirSync(folder, { recursive: true }).map(String)
      .find((name) => fs.statSync(path.join(folder, name)).isFile() && fs.readFileSync(path.join(folder, name), "utf8").startsWith("file-"))!
    fs.rmSync(path.join(folder, gone))
    const copied = await ask(w.mo.cookie, "POST", at(id, "/copy"))
    expect(copied.status, copied.text).toBe(201)
    expect(await fileStatus(w.mo.cookie, copied.body.note.id, other)).toBe(200)
    expect(await fileStatus(w.mo.cookie, copied.body.note.id, file)).toBe(404)
  })

  it("leaves nothing where there is no room on the disk, and says so", async () => {
    const { id } = await shared()
    const before = notesThere()
    const full = vi.spyOn(fs.promises, "link").mockRejectedValueOnce(failing("ENOSPC"))
    const answer = await ask(w.mo.cookie, "POST", at(id, "/copy"))
    full.mockRestore()
    expect(answer.status, answer.text).toBe(507)
    expect(notesThere()).toBe(before)
  })
})

const failing = (code: string): Error => Object.assign(new Error(code), { code })

describe("a copy's files", () => {
  const folder = (id: string): string => path.join(process.env.HUNDREDFOLD_HOME!, "human-notes", id)
  const inodes = (id: string): number[] => fs.readdirSync(folder(id)).map((name) => fs.statSync(path.join(folder(id), name)).ino).sort()

  /** A note with two files, one of them on the page twice, which Mo may read. */
  async function held(): Promise<{ id: string; files: string[] }> {
    const id = await make(w.op.cookie)
    const both = [await upload(w.op.cookie, id, `one-${notesThere()}`), await upload(w.op.cookie, id, "two")]
    for (const source of [both[0]!, both[0]!, both[1]!]) await write(id, attaches(source))
    await share(w.op.cookie, id, ids.mo, "read")
    return { id, files: both }
  }

  async function copied(id: string): Promise<string> {
    const answer = await ask(w.mo.cookie, "POST", at(id, "/copy"))
    expect(answer.status, answer.text).toBe(201)
    return answer.body.note.id
  }

  const reads = async (id: string, sources: string[]): Promise<number[]> =>
    Promise.all(sources.map((source) => fileStatus(w.mo.cookie, id, source)))

  it("are the originals' bytes under a second name, which outlast the original", async () => {
    const { id, files: sources } = await held()
    const copy = await copied(id)
    expect(inodes(copy)).toEqual(inodes(id))
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_copies").pluck().get()).toBe(0)
    await ask(w.op.cookie, "DELETE", at(id))
    expect((await ask(w.op.cookie, "DELETE", at(id, "?forever=1"))).status).toBe(200)
    expect(fs.existsSync(folder(id))).toBe(false)
    files.sweepNoteFiles(w.h.db, process.env.HUNDREDFOLD_HOME!, Date.now() + 48 * 60 * 60_000)
    expect(await reads(copy, sources)).toEqual([200, 200])
  })

  it("are not taken by the sweep as they are linked, however old the original's are", async () => {
    const { id, files: sources } = await held()
    const old = new Date(Date.now() - 48 * 60 * 60_000)
    for (const name of fs.readdirSync(folder(id))) fs.utimesSync(path.join(folder(id), name), old, old)
    const real = fs.promises.link.bind(fs.promises)
    const link = vi.spyOn(fs.promises, "link").mockImplementation(async (from, to) => {
      await real(from, to)
      files.sweepNoteFiles(w.h.db, process.env.HUNDREDFOLD_HOME!)
    })
    const copy = await copied(id).finally(() => link.mockRestore())
    expect(await reads(copy, sources)).toEqual([200, 200])
  })

  it.each(["EXDEV", "EMLINK", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM"])("are copied where the disk says %s to a link", async (code) => {
    const { id, files: sources } = await held()
    const link = vi.spyOn(fs.promises, "link").mockRejectedValue(failing(code))
    const copy = await copied(id).finally(() => link.mockRestore())
    expect(inodes(copy).filter((ino) => inodes(id).includes(ino))).toEqual([])
    expect(await reads(copy, sources)).toEqual([200, 200])
  })

  it("leave the original's where the copy is deleted for good", async () => {
    const { id, files: sources } = await held()
    const copy = await copied(id)
    await ask(w.mo.cookie, "DELETE", at(copy))
    expect((await ask(w.mo.cookie, "DELETE", at(copy, "?forever=1"))).status).toBe(200)
    expect(await reads(id, sources)).toEqual([200, 200])
  })

  it("are left as they are where one is at the new note already", async () => {
    const { id, files: sources } = await held()
    const real = fs.promises.link.bind(fs.promises)
    const link = vi.spyOn(fs.promises, "link").mockImplementation(async (from, to) => {
      await fs.promises.copyFile(from, to)
      return real(from, to)
    })
    const copy = await copied(id).finally(() => link.mockRestore())
    expect(await reads(copy, sources)).toEqual([200, 200])
    expect(await reads(id, sources)).toEqual([200, 200])
  })

  it("leave nothing behind where the second cannot be had, and are not copied for another error", async () => {
    const { id, files: sources } = await held()
    const state = (): unknown[] => [
      notesThere(), fs.readdirSync(path.dirname(folder(id))),
      ...["files", "sources", "changes", "records", "copies"].map((table) => w.h.db.prepare(`SELECT count(*) FROM human_note_${table}`).pluck().get()),
    ]
    const before = state()
    const real = fs.promises.link.bind(fs.promises)
    const link = vi.spyOn(fs.promises, "link").mockImplementationOnce(real).mockRejectedValueOnce(failing("EIO"))
    const copy = vi.spyOn(fs.promises, "copyFile")
    try {
      expect((await ask(w.mo.cookie, "POST", at(id, "/copy"))).status).toBe(500)
      expect(copy).not.toHaveBeenCalled()
    } finally {
      link.mockRestore()
      copy.mockRestore()
    }
    expect(state()).toEqual(before)
    expect(await reads(id, sources)).toEqual([200, 200])
  })

  it("leave no note where the mark cannot be taken off the finished copy", async () => {
    const { id } = await held()
    const before = notesThere()
    const real = w.h.db.prepare.bind(w.h.db)
    let failed = false
    const prepare = vi.spyOn(w.h.db, "prepare").mockImplementation(((sql: string) => {
      if (failed || !sql.startsWith("DELETE FROM human_note_copies")) return real(sql)
      failed = true
      throw Object.assign(new Error("full"), { code: "SQLITE_FULL" })
    }) as typeof w.h.db.prepare)
    const answer = await ask(w.mo.cookie, "POST", at(id, "/copy")).finally(() => prepare.mockRestore())
    expect(failed).toBe(true)
    expect(answer.status, answer.text).toBe(507)
    expect(notesThere()).toBe(before)
  })

  it("leave out one that has gone since it was looked at", async () => {
    const { id, files: sources } = await held()
    const real = fs.promises.link.bind(fs.promises)
    const link = vi.spyOn(fs.promises, "link").mockImplementationOnce(async (from, to) => {
      fs.rmSync(from)
      return real(from, to)
    })
    const copy = await copied(id).finally(() => link.mockRestore())
    expect((await reads(copy, sources)).sort()).toEqual([200, 404])
  })

  it("are kept at the next start where the note was already written, which makes it whole", async () => {
    const { id } = await held()
    const before = notesThere()
    const kept = (noteId: string): number[] => ["files", "sources", "changes", "records", "versions", "copies"]
      .map((table) => w.h.db.prepare(`SELECT count(*) FROM human_note_${table} WHERE note_id = ?`).pluck().get(noteId) as number)
    // Written and not yet finished.
    const answer = await overtaken("recordFiles", () => ask(w.mo.cookie, "POST", at(id, "/copy")), () => {
      const half = w.h.db.prepare("SELECT note_id FROM human_note_copies").pluck().get() as string
      const [files, sources, changes, records, versions] = kept(half)
      expect([changes, records]).not.toContain(0)
      purge.dropUnfinishedCopies(w.h.db, process.env.HUNDREDFOLD_HOME!)
      expect(kept(half)).toEqual([files, sources, changes, records, versions, 0])
    })
    expect(answer.status, answer.text).toBe(201)
    expect(notesThere()).toBe(before + 1)
  })

  it("are cleared at the next start where clearing a written copy stopped part way", async () => {
    const { id } = await held()
    const before = notesThere()
    const real = w.h.db.prepare.bind(w.h.db)
    let marks = 0
    // The disk is full: the mark cannot be taken off, and then the end of clearing the copy cannot be written either.
    const prepare = vi.spyOn(w.h.db, "prepare").mockImplementation(((sql: string) => {
      const mark = sql.startsWith("DELETE FROM human_note_copies")
      if (!mark && !(marks && sql.startsWith("DELETE FROM human_notes_fts"))) return real(sql)
      marks++
      throw Object.assign(new Error("full"), { code: "SQLITE_FULL" })
    }) as typeof w.h.db.prepare)
    const answer = await ask(w.mo.cookie, "POST", at(id, "/copy")).finally(() => prepare.mockRestore())
    expect(answer.status, answer.text).toBe(507)
    expect(notesThere()).toBe(before + 1)
    purge.dropUnfinishedCopies(w.h.db, process.env.HUNDREDFOLD_HOME!)
    expect(notesThere()).toBe(before)
  })

  it("are cleared with their note at the next start where the gateway stopped part way", async () => {
    const { id, files: sources } = await held()
    const before = notesThere()
    let reached = (): void => {}
    let stop = (): void => {}
    const there = new Promise<void>((resolve) => { reached = resolve })
    const gate = new Promise<never>((_, reject) => { stop = () => reject(failing("EIO")) })
    // Listed and not yet linked: where a gateway that is killed now would leave it.
    const link = vi.spyOn(fs.promises, "link").mockImplementationOnce(() => { reached(); return gate })
    try {
      const answer = ask(w.mo.cookie, "POST", at(id, "/copy"))
      await there
      expect(notesThere()).toBe(before + 1)
      const half = w.h.db.prepare("SELECT note_id FROM human_note_copies").pluck().get() as string
      purge.dropUnfinishedCopies(w.h.db, process.env.HUNDREDFOLD_HOME!)
      expect(notesThere()).toBe(before)
      for (const table of ["files", "sources", "copies"]) {
        expect(w.h.db.prepare(`SELECT count(*) FROM human_note_${table} WHERE note_id = ?`).pluck().get(half), table).toBe(0)
      }
      expect(fs.existsSync(folder(half))).toBe(false)
      stop()
      await answer
    } finally {
      link.mockRestore()
    }
    expect(await reads(id, sources)).toEqual([200, 200])
  })
})

describe("late words that could not be put anywhere", () => {
  it("are dismissed by whoever typed them, and are nothing to anybody else", async () => {
    const id = await make(w.op.cookie)
    await share(w.op.cookie, id, ids.mo, "edit")
    const item = (itemId: string, person: string): void => void w.h.db.prepare(
      "INSERT INTO human_note_unplaced (id, note_id, person, session_id, block, text, typist_known, at) VALUES (?, ?, ?, NULL, NULL, 'late', 1, ?)",
    ).run(itemId, id, person, new Date().toISOString())
    item("mine", w.moSlot)
    item("theirs", "@operator")
    const url = (itemId: string): string => at(id, `/unplaced/${itemId}`)
    const nothing = (await ask(w.mo.cookie, "DELETE", url("nothing"))).text
    expect(await ask(w.mo.cookie, "DELETE", url("theirs"))).toMatchObject({ status: 404, text: nothing })
    expect(await ask(w.op.cookie, "DELETE", url("mine"))).toMatchObject({ status: 404, text: nothing })
    expect(await ask(w.eve.cookie, "DELETE", url("mine"))).toMatchObject({ status: 404 })
    expect(rowsOf("human_note_unplaced", id)).toHaveLength(2)
    expect((await ask(w.mo.cookie, "DELETE", url("mine"))).body).toEqual({ status: "dismissed" })
    expect((await ask(w.mo.cookie, "DELETE", url("mine"))).status).toBe(404)
    // The operator's own, typed before their account was known, by their account's app.
    expect((await ask(w.op.cookie, "DELETE", url("theirs"))).status).toBe(200)
    expect(rowsOf("human_note_unplaced", id)).toEqual([])
  })
})

describe("the title a list, search and the note's details give", () => {
  const AGENT = { agent: "alice", sessionId: "agent-chat" }

  const retitles = (title: string) => (doc: Y.Doc): void => {
    const page = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:page")!
    const text = page.get("prop:title") as Y.Text
    text.delete(0, text.length)
    text.insert(0, title)
  }

  /** As an agent's save does. With `recorded` false, nothing asks for the title and words to be stored. */
  async function saves(id: string, title: string, recorded = true): Promise<void> {
    const note = open(id)
    const written = await note.write(AGENT, helper.writing((doc) => ({ result: retitles(title)(doc) })), () => true)
    if (recorded) await note.recordFiles(AGENT)
    note.release()
    expect(written).toHaveProperty("seq")
  }

  /** What each of them says, as soon as it is asked. */
  const said = async (id: string): Promise<string[]> => [
    (await ask(w.op.cookie, "GET", "/api/human-notes")).body.notes.find((note: any) => note.id === id).title,
    w.h.db.prepare("SELECT title FROM human_notes_fts WHERE rowid = (SELECT num FROM human_notes WHERE id = ?)").pluck().get(id) as string,
    (await ask(w.op.cookie, "GET", at(id))).body.note.title,
  ]
  const all = (title: string): string[] => [title, title, title]

  async function post(id: string, rest: string): Promise<void> {
    const done = await ask(w.op.cookie, "POST", at(id, rest))
    expect(done.status, done.text).toBe(200)
  }

  /** A note called First, which an agent has called Second within the moment in which words are read once. */
  async function renamedByAgent(recorded = true): Promise<string> {
    const id = await make(w.op.cookie, { title: "First" })
    await write(id, types("words. "))
    await saves(id, "Second", recorded)
    expect((await said(id))[0]).toBe(recorded ? "Second" : "First")
    return id
  }

  // The words are read off a document once in a while. Nothing here waits for that.
  beforeEach(() => void vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-01T10:00:00Z")))
  afterEach(() => {
    faults.dies = undefined
    reading.fails = false
    vi.restoreAllMocks()
  })

  const lastChange = async (id: string): Promise<string> => (await changesOf(w.op.cookie, id)).at(-1)!.id
  const firstVersion = async (id: string): Promise<string> => (await versionsOf(w.op.cookie, id))[0]!.id

  /** Whether the feeds were told, while `work` ran, that the note changed. */
  async function tells(id: string, work: () => Promise<void>): Promise<void> {
    const feed = heard(id, () => ["@operator"])
    try {
      await work()
      expect(feed.actions()).toContain("updated")
    } finally {
      feed.done()
    }
  }

  it("is the document's after an agent's change is taken back, and after that is", async () => {
    const id = await renamedByAgent()
    await tells(id, async () => post(id, `/changes/${await lastChange(id)}/undo`))
    expect(await said(id)).toEqual(all("First"))
    await tells(id, async () => post(id, `/changes/${await lastChange(id)}/undo`))
    expect(await said(id)).toEqual(all("Second"))
  })

  it.each([["is open", false], ["cannot be opened", true]])("is the version's once one is restored on a note that %s", async (_, closed) => {
    const id = await make(w.op.cookie, { title: "First" })
    // Sharing keeps a version.
    await share(w.op.cookie, id, ids.eve, "read")
    await saves(id, "Second")
    const version = await firstVersion(id)
    if (closed) await close(id)
    // Reading the words again afterwards fails: what the restore stored is all there is.
    faults.dies = (message) => (message.kind === "words" ? { how: "crash" } : undefined)
    await tells(id, () => post(id, `/versions/${version}/restore`))
    faults.dies = undefined
    expect(await said(id)).toEqual(all("First"))
  })

  it("does not stop a version being restored over a closed note where its words cannot be read", async () => {
    const id = await make(w.op.cookie, { title: "First" })
    await share(w.op.cookie, id, ids.eve, "read")
    const version = await firstVersion(id)
    await close(id)
    reading.fails = true
    await post(id, `/versions/${version}/restore`)
  })

  it("is the document's once the note has been shared, which tidies it", async () => {
    const id = await renamedByAgent(false)
    await share(w.op.cookie, id, ids.mo, "read")
    expect(await said(id)).toEqual(all("Second"))
  })
})

describe("where access is asked", () => {
  it("is the same answer for every route of a note somebody may not read as for no note at all", async () => {
    const id = await make(w.op.cookie)
    const routes: Array<[string, string]> = [
      ["GET", "/people"], ["PUT", `/people/${ids.eve}`], ["DELETE", `/people/${ids.eve}`], ["GET", "/changes"], ["GET", "/versions"],
      ["POST", "/changes/x/undo"], ["POST", "/versions/x/restore"], ["POST", "/copy"], ["DELETE", "/unplaced/x"],
    ]
    for (const [method, rest] of routes) {
      const body = method === "GET" ? undefined : {}
      const [real, none] = [await ask(w.eve.cookie, method, at(id, rest), body), await ask(w.eve.cookie, method, at(UNKNOWN, rest), body)]
      expect(real, `${method} ${rest}`).toMatchObject({ status: 404, text: none.text })
    }
    expect(access.noteAccess(w.h.db, { kind: "person", slots: [`user:${ids.eve}`] }, id)).toBe("none")
  })
})
