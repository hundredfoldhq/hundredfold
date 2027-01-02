import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js"
import type { AccessWorld } from "./access-world.js"

/**
 * The links between notes as an agent reads and saves them (specs/025-notes-canvas, contracts/agent-notes.md), on a real
 * gateway with two owners who can both open a chat, so that a title in one is a title either of them reads.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-agent-links-"))

let w: AccessWorld
let helper: typeof import("./in-process.js")
let tools: HundredfoldMcpTool[]
let eve: string

beforeAll(async () => {
  const world = await import("./access-world.js")
  w = await world.startAccessWorld()
  await world.writeEmployee("ops", "alice")
  helper = await import("./in-process.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db)
  tools = (await import("../../../mcp/note-tools.js")).buildNoteTools()
  eve = w.eve.slot
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

let made = 0

/** A chat of an agent that the operator started. */
async function chat(): Promise<string> {
  const { createSession } = await import("../../../sessions/registry.js")
  const { recordRequester } = await import("../../../calendar/privacy/requesters.js")
  const ref = `web:agent-links-${++made}`
  const { id } = createSession({
    engine: "claude", source: "web", sourceRef: ref, sessionKey: ref, employee: "alice",
    people: ["@operator"], noteBehind: ["@operator"] as never,
  } as never)
  recordRequester(w.h.db, id, { person: "@operator", source: "connector", scopeBoard: null })
  return id
}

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

interface Made {
  title: string
  body?: string
  owner?: string
  /** Shared with the other owner. */
  shared?: boolean
}

async function note({ title, body = "", owner = "@operator", shared }: Made): Promise<string> {
  const { addNote } = await import("../note-rows.js")
  const { startOfNote } = await import("../live.js")
  const { appendToNote } = await import("../markdown/index.js")
  const id = addNote(w.h.db, { owner, title, folder: "" })
  const held = w.h.context.humanNotes!.open(id)
  const by = { person: owner }
  await held.write(by, startOfNote(id, title), () => true, "made")
  await held.write(by, helper.writing((doc) => ({ result: appendToNote(doc, body, { fileAddress: String }) })), () => true)
  await held.recordFiles(by)
  held.release()
  if (shared) {
    w.h.db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, ?, 'read', ?)")
      .run(id, eve, new Date().toISOString())
  }
  return id
}

/** The note's own text, as it is stored: what is in every reader's document. */
async function stored(id: string): Promise<Array<{ insert: string; attributes?: { link?: string } }>> {
  const held = w.h.context.humanNotes!.open(id)
  const out: Array<{ insert: string; attributes?: { link?: string } }> = []
  await held.write({ person: "@operator" }, helper.writing((doc) => {
    for (const block of doc.getMap<Y.Map<unknown>>("blocks").values()) {
      const text = block.get("prop:text")
      if (text instanceof Y.Text) out.push(...text.toDelta())
    }
    return { result: undefined }
  }), () => true)
  held.release()
  return out
}

const pathOf = (id: string): string => `people/${id}.md`
const marksOf = (sessionId: string): string[] =>
  w.h.db.prepare("SELECT note_id FROM session_note_marks WHERE session_id = ? ORDER BY note_id").pluck().all(sessionId) as string[]
const read = (sessionId: string, id: string) => call(sessionId, "read_note", { path: pathOf(id) })
const chip = (words: string, id: string, block = "") => `[${words}](people/${id}.md${block} "note")`
const linking = (id: string, block = "") => `See [](people/${id}.md${block} "note") first`
const NEVER = "n999999999999999"

describe("the title of a linked note, in what an agent reads", () => {
  it("is given, and marks the chat, where everybody who opens the chat may read that note", async () => {
    const there = await note({ title: "Launch plan", shared: true })
    const from = await note({ title: "Index", body: linking(there, "#b1"), shared: true })
    const asked = await chat()

    const got = await read(asked, from)

    expect(got.note.body).toBe(`See ${chip("Launch plan", there, "#b1")} first`)
    expect(marksOf(asked)).toEqual([from, there].sort())
    expect(JSON.stringify(await stored(from))).not.toContain("Launch plan")
  })

  it("is not given where a mark with it would shut somebody out of the chat, and no mark is made", async () => {
    const there = await note({ title: "Salaries" })
    const from = await note({ title: "Index", body: linking(there), shared: true })
    const asked = await chat()

    const got = await read(asked, from)

    expect(got.note.body).toBe(`See ${chip("Linked note", there)} first`)
    expect(marksOf(asked)).toEqual([from])
    expect(JSON.stringify(got)).not.toContain("Salaries")
  })

  it("is given where the note read has already shut them out", async () => {
    const there = await note({ title: "Salaries" })
    const from = await note({ title: "Mine alone", body: linking(there) })
    const asked = await chat()

    expect((await read(asked, from)).note.body).toBe(`See ${chip("Salaries", there)} first`)
    expect(marksOf(asked)).toEqual([from, there].sort())
  })

  it("is the present one after a rename", async () => {
    const there = await note({ title: "Before", shared: true })
    const from = await note({ title: "Index", body: linking(there), shared: true })
    w.h.db.prepare("UPDATE human_notes SET title = ? WHERE id = ?").run("After [2]", there)

    expect((await read(await chat(), from)).note.body).toBe(`See ${chip("After \\[2\\]", there)} first`)
  })

  it.each([
    ["is another person's, not shared", async () => note({ title: "Their diary", owner: eve })],
    ["has been deleted", async () => {
      const id = await note({ title: "Their diary" })
      w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), id)
      return id
    }],
    ["was never there", async () => NEVER],
  ])("is Private note where the note %s", async (_how, theOther) => {
    const there = await theOther()
    const from = await note({ title: "Index", body: linking(there) })
    const asked = await chat()

    const got = await read(asked, from)

    expect(got.note.body).toBe(`See ${chip("Private note", there)} first`)
    expect(marksOf(asked)).toEqual([from])
    expect(JSON.stringify(got)).not.toContain("Their diary")
  })

  it("is taken back with the access, for a chat that had it", async () => {
    const there = await note({ title: "Their plan", owner: eve })
    w.h.db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, '@operator', 'read', ?)")
      .run(there, new Date().toISOString())
    const from = await note({ title: "Index", body: linking(there) })
    const asked = await chat()
    expect((await read(asked, from)).note.body).toContain("Their plan")

    w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(there)

    // The chat carries that note now, so its owner alone is asked about the chat; the title is not given again.
    expect((await read(await chat(), from)).note.body).toBe(`See ${chip("Private note", there)} first`)
  })
})

describe("a list of notes", () => {
  it("shows an arrow where a note links to another, and nothing of that note", async () => {
    await note({ title: "Salaries" })
    const there = await note({ title: "Unnamed elsewhere" })
    const from = await note({ title: "Arrowed", body: `[](people/${there}.md)` })

    const listed = await call(await chat(), "list_notes", { query: "people:" })

    expect(JSON.stringify(listed)).toContain("↗")
    const row = w.h.db.prepare("SELECT f.body FROM human_notes n JOIN human_notes_fts f ON f.rowid = n.num WHERE n.id = ?").pluck().get(from) as string
    expect(row.trim()).toBe("↗")
  })
})

describe("what an agent sends back between a link's brackets", () => {
  const bare = (id: string) => ({ insert: " ", attributes: { link: `/notes/people/${id}` } })

  async function readThenSave(body: (given: string, there: string) => string, shared = true) {
    const there = await note({ title: "Launch plan", shared })
    const from = await note({ title: "Index", body: linking(there), shared: true })
    const asked = await chat()
    const got = await read(asked, from)
    const saved = await call(asked, "update_note", {
      path: pathOf(from), expectedRevision: got.note.revision, body: body(got.note.body, there),
    })
    return { there, from, saved, text: await stored(from) }
  }

  it("changes nothing when sent as it was given", async () => {
    for (const shared of [true, false]) {
      const { there, text, saved, from } = await readThenSave((given) => given, shared)
      expect(saved.refused).toBeUndefined()
      expect(text).toEqual([{ insert: "See " }, bare(there), { insert: " first" }])
      expect(from).toBeTruthy()
    }
  })

  it("is not written, whatever the gateway or the agent put there", async () => {
    const { there, text } = await readThenSave((given) => `${given.replace("Launch plan", "Other words")} and more`)
    expect(text).toEqual([{ insert: "See " }, bare(there), { insert: " first and more" }])
  })

  it.each(["Private note", "Linked note", "Launch plan"])("is not written where the mark is lost from %s", async (words) => {
    const { there, text } = await readThenSave((_given, id) => `See [${words}](people/${id}.md) now`)
    expect(text).toEqual([{ insert: "See " }, bare(there), { insert: " now" }])
  })

  it("is written where the words are the agent's own", async () => {
    const { there, text } = await readThenSave((_given, id) => `See [our plan](people/${id}.md)`)
    expect(text).toEqual([{ insert: "See " }, { insert: "our plan", attributes: { link: `/notes/people/${there}` } }])
  })

  it("keeps a title the chat was not given, as words, and so says nothing about whether it is the title", async () => {
    const { there, text } = await readThenSave((_given, id) => `See [Launch plan](people/${id}.md)`, false)
    expect(text).toEqual([
      { insert: "See " }, { insert: "Launch plan", attributes: { link: `/notes/people/${there}` } },
    ])
  })

  it("makes a link of a bare address in a new note", async () => {
    const there = await note({ title: "Launch plan" })
    const asked = await chat()

    const got = await call(asked, "create_note", { title: "Fresh", folder: "people:", body: `[](people/${there}.md)` })

    const id = /people\/([A-Za-z0-9_-]+)\.md/.exec(got.note.path)![1]!
    expect(await stored(id)).toEqual([bare(there)])
  })
})

describe("a link whose title or words are awkward", () => {
  const bare = (id: string) => ({ insert: " ", attributes: { link: `/notes/people/${id}` } })

  it.each(["Costs $5", "Costs $$", "a *b* _c_ ~~d~~ &amp; e"])("stays a link when a line with it is sent back (%#)", async (title) => {
    const there = await note({ title, shared: true })
    const from = await note({ title: "Index", body: `${linking(there)} and then $6 more`, shared: true })
    const asked = await chat()
    const got = await read(asked, from)

    const saved = await call(asked, "update_note", {
      path: pathOf(from), expectedRevision: got.note.revision, body: `${got.note.body}\n\nNext line`,
    })

    expect(saved.refused).toBeUndefined()
    const text = await stored(from)
    expect(text.slice(0, 3)).toEqual([{ insert: "See " }, bare(there), { insert: " first and then $6 more" }])
    expect(JSON.stringify(text)).not.toContain(title)
  })

  it.each(["body", "append", "new note"])("is taken as the agent's own words in a %s once the chat may not read the note", async (how) => {
    const there = await note({ title: "Their plan", owner: eve })
    w.h.db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, '@operator', 'read', ?)")
      .run(there, new Date().toISOString())
    const from = await note({ title: "Index", body: linking(there) })
    const asked = await chat()
    const got = await read(asked, from)
    w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(there)
    w.h.db.prepare("UPDATE human_notes SET title = 'Secret name' WHERE id = ?").run(there)

    // The title as it now is, and one it never had: the same happens to both.
    for (const words of ["Secret name", "Another name"]) {
      const sent = `[${words}](people/${there}.md)`
      const saved = how === "new note"
        ? await call(asked, "create_note", { title: "Fresh", folder: "people:", body: sent })
        : await call(asked, "update_note", {
            path: pathOf(from), expectedRevision: got.note.revision, [how]: sent,
          })
      expect(saved.refused).toBeUndefined()
      const id = how === "new note" ? /people\/([A-Za-z0-9_-]+)\.md/.exec(saved.note.path)![1]! : from
      expect(await stored(id)).toContainEqual({ insert: words, attributes: { link: `/notes/people/${there}` } })
      expect(saved.note.body).toContain(sent)
    }
  })

  it.each(["knowledge/team/release-1.2.md", "/notes/all/n/team/release-1.2"])("leads to an agents' note written as %s", async (written) => {
    const asked = await chat()

    const got = await call(asked, "create_note", { title: "Fresh", folder: "people:", body: `[team plan](${written})` })

    const id = /people\/([A-Za-z0-9_-]+)\.md/.exec(got.note.path)![1]!
    expect(await stored(id)).toEqual([{ insert: "team plan", attributes: { link: "/notes/all/n/team/release-1%2E2" } }])
    expect(got.note.body).toBe("[team plan](knowledge/team/release-1.2.md)")
  })

  it("keeps a picture that stands between a link's brackets", async () => {
    const there = await note({ title: "Launch plan" })
    const asked = await chat()
    const picture = "https://example.com/diagram.png"

    const got = await call(asked, "create_note", {
      title: "Pictured", folder: "people:", body: `[![diagram](${picture})](people/${there}.md)`,
    })

    const id = /people\/([A-Za-z0-9_-]+)\.md/.exec(got.note.path)![1]!
    expect(JSON.stringify(await stored(id))).toContain(picture)
  })
})

describe("the size of a save to a note with many links", () => {
  it("is counted as what is new, not as every line with a link in it", async () => {
    const { addsTooMuch } = await import("../agent-limits.js")
    const { comparable } = await import("../link-titles.js")
    const row = (cell: string) => `| ${Array(9).fill(cell).join(" | ")} |`
    const table = (cell: string) => [row("h"), row("---"), ...Array(600).fill(row(cell))].join("\n")
    const had = table("[](/notes/people/abcdefgh12345678 \"note\") [plan](/notes/all/n/team/plan)")
    const sent = `${table("[A \\[long\\] title](people/abcdefgh12345678.md \"note\") [plan](knowledge/team/plan.md)")}\nword`

    expect(addsTooMuch(sent, had)).toBe(true)
    expect(addsTooMuch(comparable(sent), comparable(had))).toBe(false)
    expect(addsTooMuch(comparable(`${sent}\n${"new line\n".repeat(2500)}`), comparable(had))).toBe(true)
  })
})

describe("a note with more links than are given titles", () => {
  it("says only that the rest are linked", async () => {
    const { linksGiven, TITLES_AT_MOST } = await import("../link-titles.js")
    const { agentText } = await import("../markdown/agent-text.js")
    const ids = Array.from({ length: TITLES_AT_MOST + 2 }, (_, at) => `m${String(at).padStart(15, "0")}`)

    const given = linksGiven(w.h.db, await chat(), agentText(ids.map((id) => `[](/notes/people/${id} "note")`).join("\n\n")))

    expect(given.split("\n\n")).toEqual(ids.map((id, at) => chip(at < TITLES_AT_MOST ? "Private note" : "Linked note", id)))
  })
})
