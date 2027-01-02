import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { AccessWorld } from "./access-world.js"

/**
 * T052 (specs/025-notes-canvas, FR-013, FR-015): an agents' note copied into a person's notes, asked of a real gateway
 * with its own port and a temporary home.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-copy-"))

let w: AccessWorld
let world: typeof import("./access-world.js")
let helper: typeof import("./in-process.js")
let identity: typeof import("../../../mcp/identity.js")
let registry: typeof import("../../../sessions/file-registry.js")
let sessions: typeof import("../../../sessions/registry.js")
let marks: typeof import("../../../calendar/privacy/marks.js")
let paths: typeof import("../../../shared/paths.js")
let members: string

beforeAll(async () => {
  world = await import("./access-world.js")
  w = await world.startAccessWorld()
  helper = await import("./in-process.js")
  identity = await import("../../../mcp/identity.js")
  registry = await import("../../../sessions/file-registry.js")
  sessions = await import("../../../sessions/registry.js")
  marks = await import("../../../calendar/privacy/marks.js")
  paths = await import("../../../shared/paths.js")
  w.h.context.humanNotes = helper.testNotes(w.h.db)
  members = w.mo.cookie
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const MISSING = "knowledge/nothing/here.md"

function agentNote(relative: string, text: string): string {
  const target = path.join(w.h.home, "knowledge", relative)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
  return `knowledge/${relative}`
}

const fileOf = (notePath: string): Buffer => fs.readFileSync(path.join(w.h.home, notePath))

/** `cookie: null` is nobody signed in. */
const ask = (method: string, url: string, cookie: string | null | undefined, body?: unknown, headers: Record<string, string> = {}): Promise<BoardReply> =>
  w.h.request(method, url, {
    cookie: cookie ?? undefined, ...(body === undefined ? {} : { body }),
    headers: { ...(cookie ? { "sec-fetch-site": "same-origin" } : {}), ...headers },
  })

const preview = (fromNote: string, cookie: string | null = w.op.cookie, headers?: Record<string, string>): Promise<BoardReply> =>
  ask("POST", "/api/human-notes/preview", cookie, { fromNote }, headers)

const make = (fromNote: string, revision: unknown, cookie: string | null = w.op.cookie, extra: object = {}): Promise<BoardReply> =>
  ask("POST", "/api/human-notes", cookie, { fromNote, revision, ...extra })

const count = (): number => w.h.db.prepare("SELECT count(*) FROM human_notes").pluck().get() as number

async function copied(fromNote: string, cookie = w.op.cookie): Promise<{ id: string; seen: BoardReply["body"] }> {
  const seen = await preview(fromNote, cookie)
  expect(seen.status, seen.text).toBe(200)
  const made = await make(fromNote, seen.body.revision, cookie)
  expect(made.status, made.text).toBe(201)
  return { id: made.body.note.id, seen: seen.body }
}

const row = (id: string) => w.h.db.prepare("SELECT owner, title, folder, made_from, locked, open_to_company FROM human_notes WHERE id = ?").get(id) as Record<string, unknown>

const drawn = async (id: string, cookie = w.op.cookie): Promise<string> => {
  const reply = await ask("GET", `/api/human-notes/${id}`, cookie)
  expect(reply.status, reply.text).toBe(200)
  return reply.body.markdown as string
}

describe("the copy of an agents' note", () => {
  const TEXT = "---\nowner: gardeners\n---\n# Orchard rota\n\nPick the pears.\n\n| day | who |\n| --- | --- |\n| Monday | Ada |\n\n<div>bring gloves</div>\n"
  let from: string

  beforeAll(() => { from = agentNote("product/orchard.md", TEXT) })

  it("is previewed as it will be, with what differs, and nothing is made", async () => {
    const before = count()
    const seen = await preview(from)
    expect(seen.status, seen.text).toBe(200)
    expect(seen.body).toMatchObject({ title: "Orchard rota", folder: "" })
    for (const words of ["owner: gardeners", "Pick the pears.", "Monday", "<div>bring gloves</div>"]) expect(seen.body.markdown).toContain(words)
    expect(seen.body.differences).toEqual(["A block of HTML is kept as code.", "The settings at the top of the file are kept as code."])
    expect(count()).toBe(before)
  })

  it("is a note of the presser's own that reads as the preview did, shared with nobody, and the file is untouched", async () => {
    const was = fileOf(from)
    const { id, seen } = await copied(from)
    expect(await drawn(id)).toBe(seen.markdown)
    expect(row(id)).toEqual({ owner: "@operator", title: "Orchard rota", folder: "", made_from: from, locked: 0, open_to_company: 1 })
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_people WHERE note_id = ?").pluck().get(id)).toBe(0)
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_copies").pluck().get()).toBe(0)
    expect(fileOf(from).equals(was)).toBe(true)
  })

  it("goes into a folder of the same name only where the presser already has one", async () => {
    const mine = await ask("POST", "/api/human-notes", w.op.cookie, { title: "Kept", folder: "product" })
    expect(mine.status).toBe(201)
    const { id, seen } = await copied(from)
    expect(seen.folder).toBe("product")
    expect(row(id).folder).toBe("product")
    // Another owner has no such folder of their own.
    const theirs = await preview(from, w.eve.cookie)
    expect(theirs.body.folder).toBe("")
  })

  it("has plain words for its title, and does not say them again under it", async () => {
    const note = agentNote("product/yard.md", "---\nowner: gardeners\n---\n# Yard **plan**\n\nRake it.\n")
    const { id, seen } = await copied(note)
    expect(seen.title).toBe("Yard plan")
    expect(row(id).title).toBe("Yard plan")
    expect(await drawn(id)).not.toContain("# Yard")
    expect(await drawn(id)).toContain("Rake it.")
  })

  it("keeps a first heading that holds an address, under the title", async () => {
    const note = agentNote("product/map.md", "# [Map](https://example.test/map)\n\nRake it.\n")
    const { id, seen } = await copied(note)
    expect(seen.title).toBe("Map")
    expect(await drawn(id)).toContain("# [Map](https://example.test/map)")
  })

  it("does not leave the helper running once composing is all that was asked of it", async () => {
    const started: Parameters<typeof helper.testNotes>[2] = []
    const notes = helper.testNotes(w.h.db, {}, started)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      await notes.compose({ person: "@operator" }, { title: "Rest", markdown: "Words.", pictures: [] })
      const stopped = vi.spyOn(started[0]!, "kill")
      await vi.advanceTimersByTimeAsync(5_000)
      expect(stopped).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(stopped).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      await notes.close()
    }
  })

  it("does not tell whoever a copy is shared with where it came from", async () => {
    const { id } = await copied(from)
    const shared = await ask("GET", `/api/human-notes/${id}`, w.op.cookie)
    expect(shared.text).not.toContain("product/orchard.md")
  })

  it("is not made of a file that has changed since it was seen", async () => {
    const note = agentNote("product/changing.md", "# Changing\n\nOne jar.\n")
    const seen = await preview(note)
    fs.writeFileSync(path.join(w.h.home, note), "# Changing\n\nTwo jars.\n")
    const before = count()
    const made = await make(note, seen.body.revision)
    expect([made.status, made.body.refused]).toEqual([409, "changed"])
    expect(count()).toBe(before)
    expect((await preview(note)).body.markdown).toContain("Two jars.")
  })

  it("takes its title and folder from the file and from nowhere else", async () => {
    const seen = await preview(from)
    for (const extra of [{ title: "Mine" }, { folder: "x" }]) expect((await make(from, seen.body.revision, w.op.cookie, extra)).status).toBe(400)
    expect((await make(from, undefined)).status).toBe(400)
  })

  it("is refused past what one copy may hold, and nothing is cut", async () => {
    const long = agentNote("product/long.md", Array.from({ length: 7000 }, (_, at) => `- crate ${at}`).join("\n"))
    const seen = await preview(long)
    expect([seen.status, seen.body.error]).toEqual([413, "This note is too long to copy"])
  })
})

describe("what is not offered, and who may not", () => {
  let from: string
  let instructions: string
  let included: string

  beforeAll(() => {
    from = agentNote("offered.md", "# Offered\n\nWords.\n")
    instructions = agentNote("departments/ops/INSTRUCTIONS.md", "# Instructions\n\nSecret to nobody.\n")
    included = agentNote("always.md", "# Always\n\nIn every chat.\n")
    ;(w.h.context.config as { context?: unknown }).context = { alwaysInclude: ["knowledge/always.md"] }
  })

  const notOffered = async (notePath: string, cookie = w.op.cookie): Promise<void> => {
    const [seen, unknown] = [await preview(notePath, cookie), await preview(MISSING, cookie)]
    expect([seen.status, seen.text], notePath).toEqual([404, unknown.text])
    const made = await make(notePath, "x".repeat(64), cookie)
    expect([made.status, made.text], notePath).toEqual([404, unknown.text])
  }

  it("offers no file the gateway reads into chats, however it is named, and nothing outside agents' notes", async () => {
    fs.linkSync(path.join(w.h.home, instructions), path.join(w.h.home, "knowledge", "second-name.md"))
    fs.mkdirSync(path.join(w.h.home, "docs"), { recursive: true })
    fs.writeFileSync(path.join(w.h.home, "docs", "guide.md"), "# Guide\n")
    for (const notePath of [instructions, included, "knowledge/second-name.md", "knowledge/departments/../always.md",
      "knowledge/departments/ops/instructions.MD", "docs/guide.md", "../CLAUDE.md", "knowledge/nothing/here.md"]) {
      await notOffered(notePath)
    }
    expect((await preview(from)).status).toBe(200)
  })

  it("offers a department's state file", async () => {
    const state = agentNote("departments/ops/state.md", "# State\n\n- one: two\n")
    expect((await preview(state)).status).toBe(200)
  })

  it("puts Copy to my notes on what may be copied, for a person, and answers an agent as ever", async () => {
    const read = (notePath: string, cookie: string | undefined, headers: Record<string, string> = {}) =>
      ask("GET", `/api/notes/read?path=${encodeURIComponent(notePath)}`, cookie, undefined, headers)
    expect((await read(from, w.op.cookie)).body.note.copy).toBe(true)
    expect((await read(instructions, w.op.cookie)).body.note.copy).toBeUndefined()
    const store = await import("../../store.js")
    const asEver = store.readNote(from, w.h.home)
    expect(asEver.ok).toBe(true)
    const id = sessions.createSession({ engine: "claude", source: "web", sourceRef: "web:copy", employee: "alice", people: ["@operator"], noteBehind: ["@operator"] } as never).id
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
    const agent = await read(from, undefined, {
      authorization: `Bearer ${GATEWAY_TOKEN}`, [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: id, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    })
    expect(agent.status, agent.text).toBe(200)
    expect(agent.text).toBe(JSON.stringify({ note: (asEver as { value: unknown }).value }))
  })

  it("is for a person at the app: never a chat, the gateway's token, another origin or nobody", async () => {
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
    const askers: Array<[string, string | null, Record<string, string>]> = [
      ["the gateway's own token", null, { authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the owner's browser saying it is a chat", w.op.cookie, { [identity.CALLER_SESSION_HEADER]: "x" }],
      ["a page of another origin", w.op.cookie, { "sec-fetch-site": "same-site" }],
      ["nobody signed in", null, {}],
    ]
    const before = count()
    for (const [who, cookie, headers] of askers) {
      expect((await preview(from, cookie, headers)).status, who).toBeGreaterThanOrEqual(401)
      const made = await ask("POST", "/api/human-notes", cookie, { fromNote: from, revision: "x" }, headers)
      expect(made.status, who).toBeGreaterThanOrEqual(401)
    }
    expect(count()).toBe(before)
  })

  it("is not a board member's: no agents' note reaches one", async () => {
    const before = count()
    expect((await preview(from, members)).status).toBe(403)
    const made = await make(from, "x".repeat(64), members)
    expect(made.status).toBe(404)
    expect(count()).toBe(before)
  })

  it("is not there while Notes is off", async () => {
    const config = w.h.context.config as { gateway: { notesEnabled?: boolean } }
    config.gateway.notesEnabled = false
    try {
      expect((await preview(from)).status).toBe(404)
      expect((await make(from, "x")).status).toBe(404)
    } finally {
      delete config.gateway.notesEnabled
    }
  })
})

describe("the pictures of a copy", () => {
  const png = (tail: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)])
  const key = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")

  /** A file in the gateway's store, as an upload or an agent leaves one. */
  function stored(id: string, bytes: Buffer, name = `${id}.png`): string {
    const file = path.join(paths.FILES_DIR, id, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
    registry.insertFile({ id, filename: name, size: bytes.length, mimetype: "image/png", path: file })
    return `/api/files/${id}`
  }

  /** Puts a stored file in a chat that has read a person's note, which closes it to the company's agents. */
  function closeOff(id: string): void {
    const noteId = world.makeNote(w.h, {})
    const chat = sessions.createSession({ engine: "claude", source: "web", sourceRef: `web:${id}`, people: ["@operator"] } as never).id
    marks.recordNoteMarks(w.h.db, chat, [noteId])
    w.h.db.prepare("INSERT INTO file_chats (file_id, session_id) VALUES (?, ?)").run(id, chat)
  }

  const onDisk = (noteId: string): string[] => {
    const folder = path.join(w.h.home, "human-notes", noteId)
    return fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []
  }

  it("takes in a stored picture anybody's agents may open, as the note's own, and leaves the rest as links", async () => {
    const open = png("open"), closed = png("closed"), page = Buffer.from("<script></script>")
    const note = agentNote("pictures.md", [
      "# Pictures", "",
      `![open one](${stored("open-pic", open)})`, "",
      `![closed one](${stored("closed-pic", closed)})`, "",
      `![a page](${stored("page-pic", page)})`, "",
      "![gone](/api/files/never-was)", "",
      "![on disk](../secrets.png)", "",
      "![far](https://example.test/far.png)", "",
    ].join("\n"))
    closeOff("closed-pic")
    const { id, seen } = await copied(note)
    expect(seen.differences).toEqual([
      "A picture that is a file on a computer is kept as text.",
      "A picture that cannot be taken in is kept as text.",
      "A picture that not everyone may open is kept as text.",
      "Pictures from the internet load when you click them.",
    ])
    expect(onDisk(id)).toEqual([key(open)])
    // Kept as the words it was written as, which the text escapes.
    const words = (await drawn(id)).replaceAll("\\", "")
    for (const address of ["/api/files/closed-pic", "/api/files/page-pic", "/api/files/never-was", "../secrets.png"]) {
      expect(words).toContain(`](${address})`)
    }
    expect(await drawn(id)).toContain(`![open one](/api/human-notes/${id}/files/`)
    const source = Buffer.from(key(open), "hex").toString("base64url") + "="
    const got = await ask("GET", `/api/human-notes/${id}/files/${encodeURIComponent(source)}`, w.op.cookie)
    expect([got.status, got.bytes]).toEqual([200, open])
  })

  it("shows in the preview each picture the copy will hold, from where it is now", async () => {
    const at = stored("seen-pic", png("seen"))
    const seen = await preview(agentNote("seen.md", `# Seen\n\n![the red yard](${at})\n`))
    expect(seen.body.pictures).toEqual([at])
    expect(seen.body.markdown).toContain(`![the red yard](${at})`)
    expect(seen.body.markdown).not.toContain("/api/human-notes/")
  })

  it("keeps the address of every link to a stored picture, as text, and says so", async () => {
    const at = stored("linked-pic", png("linked"))
    const note = agentNote("links.md", [
      "# Links", "", `![shown](${at})`, "", `See [the plan](${at}) here, and [once more][ref].`, "",
      "| where |", "| --- |", `| [in a cell](${at}) |`, "",
      "```canvas", `card a1: [on a card](${at})`, "```", "", `[ref]: ${at}`, "",
    ].join("\n"))
    const { id, seen } = await copied(note)
    expect(seen.differences).toContain("A link that the note cannot follow is kept as text.")
    const words = (await drawn(id)).replaceAll("\\", "")
    for (const name of ["the plan", "in a cell", "on a card"]) expect(words).toContain(`[${name}](${at})`)
    expect(words).toContain("[once more][ref]")
    expect(words).toContain(`[ref]: ${at}`)
    expect(words).toContain("![shown](/api/human-notes/")
  })

  it("takes in no picture past the number a copy may hold", async () => {
    const at = stored("past-pic", png("past"))
    const many = Array.from({ length: 200 }, (_, n) => `![n](/api/files/none-${n})`).join("\n\n")
    const seen = await preview(agentNote("many.md", `# Many\n\n${many}\n\n![past](${at})\n`))
    expect(seen.body.pictures).toEqual([])
    expect(seen.body.differences).toEqual(["A picture that cannot be taken in is kept as text."])
  })

  it("asks again at the press, and shows anew what may no longer be taken", async () => {
    const bytes = png("taken-back")
    const note = agentNote("later.md", `# Later\n\n![later](${stored("later-pic", bytes)})\n`)
    const seen = await preview(note)
    expect(seen.body.differences).toEqual([])
    closeOff("later-pic")
    const before = count()
    const made = await make(note, seen.body.revision)
    expect([made.status, made.body.refused]).toEqual([409, "changed"])
    expect(count()).toBe(before)
    expect((await preview(note)).body.differences).toEqual(["A picture that not everyone may open is kept as text."])
  })
})
