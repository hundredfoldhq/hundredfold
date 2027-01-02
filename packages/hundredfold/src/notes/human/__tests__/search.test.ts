import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { AccessWorld } from "./access-world.js"

/**
 * T050 (specs/025-notes-canvas, FR-016, FR-032): words found in people's notes, asked on a real gateway with a temporary
 * home, with the notes helper run in the test's process.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-search-"))

let w: AccessWorld
let helper: typeof import("./in-process.js")
let blocks: typeof import("./live-world.js")
let events: typeof import("../events.js")
let search: typeof import("../search.js")

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  helper = await import("./in-process.js")
  blocks = await import("./live-world.js")
  events = await import("../events.js")
  search = await import("../search.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db, { changed: (id) => events.tellNoteChanged(w.h.context.emit, id, "updated") })
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const ask = (cookie: string, method: string, url: string, body?: unknown): Promise<BoardReply> =>
  w.h.request(method, url, { cookie, body, headers: { "sec-fetch-site": "same-origin" } })

async function make(cookie: string, title: string): Promise<string> {
  const made = await ask(cookie, "POST", "/api/human-notes", { title })
  expect(made.status, made.text).toBe(201)
  return made.body.note.id
}

async function write(id: string, work: (doc: Y.Doc) => void): Promise<void> {
  const held = w.h.context.humanNotes!.open(id)
  const written = await held.write({ person: "@operator" }, helper.writing((doc) => ({ result: work(doc) })), () => true)
  await held.recordFiles({ person: "@operator" })
  held.release()
  expect(written).toHaveProperty("seq")
}

/** The ids of the page's card and its first line. */
function pageParts(doc: Y.Doc): { card: string; line: string } {
  const all = [...blocks.blocks(doc)]
  return {
    card: all.find(([, block]) => block.get("sys:flavour") === "affine:note")![0],
    line: all.find(([, block]) => block.get("sys:flavour") === "affine:paragraph")![0],
  }
}

/** A line on the page, a card on the canvas and a shape with words in it. */
function fill(doc: Y.Doc, page: string, card: string, shape: string): void {
  const { line } = pageParts(doc)
  const root = [...blocks.blocks(doc)].find(([, block]) => block.get("sys:flavour") === "affine:page")![0]
  blocks.textOf(doc, line).insert(0, page)
  blocks.addBlock(doc, "canvascard", "affine:note", root, { "prop:displayMode": "edgeless" })
  blocks.addParagraph(doc, "cardline", card, "canvascard")
  const surface = [...blocks.blocks(doc).values()].find((block) => block.get("sys:flavour") === "affine:surface")!
  const held = (surface.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>
  held.set("drawnshape", new Y.Map<unknown>([["id", "drawnshape"], ["type", "shape"], ["text", new Y.Text(shape)]]))
}

const found = async (cookie: string, words: string): Promise<Array<Record<string, any>>> => {
  const answer = await ask(cookie, "GET", `/api/human-notes?q=${encodeURIComponent(words)}`)
  expect(answer.status, answer.text).toBe(200)
  return answer.body.notes
}

describe("a person's search of their notes", () => {
  let id: string

  beforeAll(async () => {
    id = await make(w.op.cookie, "Harbour plan")
    await write(id, (doc) => fill(doc, "Dredge before the spring tides.", "Order the marzipan buoys", "Quayside crane"))
  })

  it("finds words on the page, on a card of the canvas and in a shape", async () => {
    for (const words of ["spring", "marzipan", "quayside"]) {
      expect((await found(w.op.cookie, words)).map((note) => note.id), words).toEqual([id])
    }
    const [note] = await found(w.op.cookie, "marzip")
    expect(note.found.snippet).toContain("the <mark>marzip</mark>an buoys")
  })

  it("shows the title for what is found by its title alone", async () => {
    const [note] = await found(w.op.cookie, "harbour")
    expect(note.found).toEqual({ snippet: "<mark>Harbour</mark> plan" })
  })

  it("needs every word, and finds them as soon as they are written", async () => {
    expect(await found(w.op.cookie, "harbour marzipan")).toHaveLength(1)
    expect(await found(w.op.cookie, "harbour zeppelin")).toHaveLength(0)
    await write(id, (doc) => void blocks.textOf(doc, "cardline").insert(0, "zeppelin "))
    expect(await found(w.op.cookie, "harbour zeppelin")).toHaveLength(1)
  })

  it("puts a note with a word in its title before a newer one with it only in its words", async () => {
    const titled = await make(w.op.cookie, "Lantern list")
    const newer = await make(w.op.cookie, "Stores")
    await write(newer, (doc) => void blocks.textOf(doc, pageParts(doc).line).insert(0, "one lantern"))
    expect((await found(w.op.cookie, "lantern")).map((note) => note.id)).toEqual([titled, newer])
  })

  it("answers with the whole list where nothing is asked for, and refuses more words than a search has", async () => {
    expect((await found(w.op.cookie, "")).map((note) => note.id)).toContain(id)
    expect((await ask(w.op.cookie, "GET", `/api/human-notes?q=${"a".repeat(201)}`)).status).toBe(400)
  })

  it("is each person's own: nobody else's note is found, shared ones are, and no longer once taken back or deleted", async () => {
    const theirs = await make(w.mo.cookie, "Mine alone")
    await write(theirs, (doc) => void blocks.textOf(doc, pageParts(doc).line).insert(0, "gooseberry"))
    const answer = (cookie: string, words: string) => ask(cookie, "GET", `/api/human-notes?q=${words}`).then((reply) => reply.text)
    expect(await found(w.mo.cookie, "gooseberry")).toHaveLength(1)
    // The same answer, to the byte, as for a word that is in no note.
    expect(await answer(w.eve.cookie, "gooseberry")).toBe(await answer(w.eve.cookie, "nowhereatall"))
    expect(await found(w.mo.cookie, "marzipan")).toHaveLength(0)

    const role = await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/people/${w.mo.userId}`, { role: "read" })
    expect(role.status, role.text).toBe(200)
    expect((await found(w.mo.cookie, "marzipan")).map((note) => note.id)).toEqual([id])
    expect((await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}/people/${w.mo.userId}`)).status).toBe(200)
    expect(await found(w.mo.cookie, "marzipan")).toHaveLength(0)

    expect((await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/people/${w.mo.userId}`, { role: "edit" })).status).toBe(200)
    expect((await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)).status).toBe(200)
    expect(await found(w.mo.cookie, "marzipan")).toHaveLength(0)
    expect((await found(w.op.cookie, "marzipan")).map((note) => note.deletedAt !== null)).toEqual([true])
  })
})

describe("the command palette", () => {
  let id: string

  beforeAll(async () => {
    id = await make(w.op.cookie, "Orchard rota")
    await write(id, (doc) => fill(doc, "Pick on Monday.", "Borrow the quince ladder", "Cider press"))
    fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "knowledge", "garden"), { recursive: true })
    fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "knowledge", "garden", "pruning.md"),
      `# Pruning\n\n${"Cut back in winter. ".repeat(40)}Leave the quince until last.\n`)
  })

  const palette = async (cookie: string, words: string): Promise<Array<Record<string, any>>> => {
    const answer = await ask(cookie, "GET", `/api/search/global?q=${encodeURIComponent(words)}&scope=note`)
    expect(answer.status, answer.text).toBe(200)
    return answer.body.results
  }

  it("finds both kinds of note, says which each is, and gives the address of the block", async () => {
    const results = await palette(w.op.cookie, "quince")
    expect(results.map((one) => [one.url, one.look, one.preview.subtitle])).toEqual(expect.arrayContaining([
      [`/notes/people/${id}`, "canvas", "Your note"],
      ["/notes/f/garden/n/garden/pruning", "markdown", "garden"],
    ]))
    expect(results).toHaveLength(2)
    const [theirs] = results.filter((one) => one.id === id)
    expect(theirs!.reason).toEqual([{ field: "body", snippet: expect.stringContaining("<mark>quince</mark> ladder") }])
  })

  it("has an answer that holds a person's note kept in no browser's cache", async () => {
    const kept = async (words: string) =>
      (await ask(w.op.cookie, "GET", `/api/search/global?q=${encodeURIComponent(words)}`)).header("cache-control")
    expect(await kept("quince")).toBe("no-store")
    // Nothing of a person's note is in this one: only a Markdown note's words.
    expect(await kept("winter")).toBeNull()
  })

  it("finds a person's note for nobody who may not read it, and not once it is deleted", async () => {
    // A board member has no search of this sort at all.
    expect((await ask(w.mo.cookie, "GET", "/api/search/global?q=cider")).status).toBe(403)
    expect((await palette(w.eve.cookie, "cider")).map((one) => one.id)).toEqual([])
    expect((await ask(w.op.cookie, "PUT", `/api/human-notes/${id}/people/${w.eve.id}`, { role: "read" })).status).toBe(200)
    const [shared] = await palette(w.eve.cookie, "cider")
    expect([shared!.id, shared!.preview.subtitle]).toEqual([id, expect.stringMatching(/^Shared by /)])
    expect((await ask(w.op.cookie, "DELETE", `/api/human-notes/${id}`)).status).toBe(200)
    expect(await palette(w.eve.cookie, "cider")).toEqual([])
    expect(await palette(w.op.cookie, "cider")).toEqual([])
  })

  it("gives a chat no person's note, whatever it may read with people:", async () => {
    const other = await make(w.op.cookie, "Beehive log")
    await write(other, (doc) => void blocks.textOf(doc, pageParts(doc).line).insert(0, "smoker"))
    const { searchNoteResults } = await import("../../../search/note-results.js")
    const parsed = { facets: [], freeText: "smoker", todoId: null, literal: false }
    const asked = (reader: unknown) => searchNoteResults(parsed, { limit: 10, reader: reader as never, operatorName: "Operator" })
    expect(asked({ kind: "session", sessionId: "a-chat", employee: null })).toEqual({ results: [], total: 0 })
    expect(asked({ kind: "person", slots: ["@operator"] }).total).toBe(1)
  })
})

describe("how words are matched", () => {
  const among = (rows: Array<[title: string, body: string]>): string[] =>
    rows.map(([title, body], n) => {
      const noteId = blocks.addNoteRow(w.h.db, title)
      const num = w.h.db.prepare("SELECT num FROM human_notes WHERE id = ?").pluck().get(noteId)
      w.h.db.prepare("INSERT INTO human_notes_fts (rowid, title, body) VALUES (?, ?, ?)").run(num, title, body)
      w.h.db.prepare("UPDATE human_notes SET updated_at = ? WHERE id = ?").run(`2026-01-01T00:00:${String(10 + n)}.000Z`, noteId)
      return noteId
    })
  const matches = (ids: string[], words: string, limit?: number) =>
    search.searchNotes(w.h.db, ids, { wanted: search.wantedWords(words), limit })

  it("matches the start of a word, whatever its accents and case, and across what is not one", () => {
    const ids = among([["One", "Crème brûlée at the CAFÉ"], ["Two", "decafe\u0301inated, and a cafe\u0301"], ["Three", "re-open the sea wall"]])
    const titles = (words: string) => matches(ids, words).map((hit) => hit.title)
    expect(titles("cafe")).toEqual(["Two", "One"])
    expect(titles("CRÈME brulee")).toEqual(["One"])
    expect(titles("afe")).toEqual([])
    expect(titles("re-op")).toEqual(["Three"])
    expect(titles("sea.wall")).toEqual(["Three"])
    expect(titles("(")).toEqual([])
    expect(matches(ids, "cafe")[0]!.snippet).toBe("decafe\u0301inated, and a «cafe\u0301»")
  })

  it("reads only the notes it is given, titles first and then the newest, and keeps to the limit", () => {
    const ids = among([["Kelp beds", "x"], ["Old", "kelp"], ["New", "kelp kelp"], ["Not given", "kelp"]])
    const titles = (limit?: number) => matches(ids.slice(0, 3), "kelp", limit).map((hit) => hit.title)
    expect(titles()).toEqual(["Kelp beds", "New", "Old"])
    expect(titles(2)).toEqual(["Kelp beds", "New"])
  })

  it("finds nothing for what has no letter or number, and passes it over beside a word", () => {
    const ids = among([["Signs", "a warning \u26a0\ufe0f and a heart \u2764\ufe0f"]])
    for (const typed of ["\u2764\ufe0f", "\u26a0\ufe0f", "\u0301", "--"]) expect(matches(ids, typed), typed).toEqual([])
    expect(matches(ids, "\u2764\ufe0f heart")).toHaveLength(1)
  })

  it("matches both shapes of a sigma, and inside words written without spaces", () => {
    const ids = among([["Greek", "ΟΔΟΣ and οδος"], ["Chinese", "\u660e\u5929\u7684\u4f1a\u8bae"]])
    expect(matches(ids, "\u03bf\u03b4\u03bf\u03c2")[0]!.snippet).toBe("«ΟΔΟΣ» and «οδος»")
    expect(matches(ids, "ΟΔΟΣ")).toHaveLength(1)
    expect(matches(ids, "\u4f1a\u8bae")[0]!.snippet).toBe("\u660e\u5929\u7684«\u4f1a\u8bae»")
  })

  it("marks the words themselves where accents are written apart, or stand before them", () => {
    const ids = among([["Apart", "x \u0301 re\u0301sume\u0301, done"]])
    expect(matches(ids, "resume")[0]!.snippet).toBe("x \u0301 «re\u0301sume\u0301», done")
    expect(matches(ids, "done")[0]!.snippet).toBe("x \u0301 re\u0301sume\u0301, «done»")
  })

  it("answers promptly for long texts and long searches", () => {
    const many = (text: string) => among([["Long", text]])
    const cases: Array<[string, string]> = [
      [`a${"\u0301".repeat(4)}`.repeat(200), `${"a-".repeat(60)}b`],
      [`don${"\u0301".repeat(20_000)}`, "don't"],
      ["a ".repeat(100_000), `${"a-".repeat(30)}b`],
      [`a${"!".repeat(100_000)}`.repeat(3), "a-b"],
      ["needle in hay. ".repeat(20_000), Array.from({ length: 500 }, (_, n) => `w${n}`).join(" ")],
      ["字".repeat(300_000), `${"字".repeat(1_023)}末`],
    ]
    for (const [body, typed] of cases) {
      const ids = many(body)
      const before = performance.now()
      matches(ids, typed)
      expect(performance.now() - before, typed.slice(0, 20)).toBeLessThan(1000)
    }
  })

  it("shows a few words round the first match", () => {
    const ids = among([["Long", `${"before ".repeat(30)}needle${" after".repeat(30)}`]])
    const snippet = matches(ids, "needle")[0]!.snippet!
    expect(snippet).toMatch(/^….*before «needle» after.*…$/)
    expect(snippet.length).toBeLessThan(140)
  })

})
