import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { BoardReply } from "../../../accounts/__tests__/board-harness.js"
import type { AccessWorld, NoteOpts } from "./access-world.js"
import type { Running } from "./in-process.js"

/**
 * T025 (specs/025-notes-canvas, FR-014, FR-020, FR-032): a note's pictures and files, asked for on a real gateway with its
 * own port and a temporary home. A note is stored with a file in it through the live document, as whatever serves it will.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-files-"))

let w: AccessWorld
let FROM_THE_START: string
let world: typeof import("./access-world.js")
let files: typeof import("../files.js")
let helper: typeof import("./in-process.js")
let blocks: typeof import("./live-world.js")
let identity: typeof import("../../../mcp/identity.js")

/** An editor, a reader and a note of the operator's that both are on. */
let editor: string
let reader: string
/** Another member, on no note. */
let stranger: string

beforeAll(async () => {
  world = await import("./access-world.js")
  w = await world.startAccessWorld()
  FROM_THE_START = (await import("../access.js")).FROM_THE_START
  files = await import("../files.js")
  helper = await import("./in-process.js")
  blocks = await import("./live-world.js")
  identity = await import("../../../mcp/identity.js")
  editor = w.mo.cookie
  const second = await w.h.join("rae@example.test", "viewer")
  reader = second.cookie
  stranger = (await w.h.join("sid@example.test", "viewer")).cookie
}, 120_000)

afterAll(async () => { await w?.h.close() })

const DAY = 24 * 60 * 60 * 1000
const slotOf = (email: string): string => `user:${w.h.db.prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string}`

/** A note of the operator's, which the editor may edit and the reader may read. */
const sharedNote = (opts: NoteOpts = {}): string =>
  world.makeNote(w.h, { edit: [w.moSlot], read: [slotOf("rae@example.test")], ...opts })

const png = (tail: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)])

/** The name the editor gives a file: the hash of its bytes, as BlockSuite writes it. */
const sourceOf = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("base64").replace(/\+/g, "-").replace(/\//g, "_")

function form(bytes: Buffer, name = "picture.png", type = "image/png"): FormData {
  const made = new FormData()
  made.set("file", new Blob([new Uint8Array(bytes)], { type }), name)
  return made
}

const upload = (cookie: string | undefined, note: string, bytes: Buffer, name?: string, type?: string): Promise<BoardReply> =>
  w.h.request("POST", `/api/human-notes/${note}/files`, { cookie, rawBody: form(bytes, name, type), headers: cookie ? { "sec-fetch-site": "same-origin" } : {} })

const open = (cookie: string | undefined, note: string, source: string, headers: Record<string, string> = {}): Promise<BoardReply> =>
  w.h.request("GET", `/api/human-notes/${note}/files/${encodeURIComponent(source)}`, { cookie, headers })

/** Everything of an answer that could tell one from another. */
const answer = (reply: BoardReply): unknown => [reply.status, reply.text, reply.header("content-type"), reply.header("content-disposition"), reply.header("cache-control")]

/** Stores the note through its live document, with a picture block for each source and no other. */
async function storeWith(note: string, ...sources: string[]): Promise<void> {
  const notes = helper.testNotes(w.h.db)
  const held = notes.open(note)
  const written = await held.write({ person: "@operator" }, helper.writing((doc) => {
    if (!blocks.blocks(doc).has("page")) blocks.writeStart(doc)
    doc.transact(() => {
      const children = blocks.children(doc, "note")
      for (const id of [...blocks.blocks(doc).keys()].filter((key) => key.startsWith("picture"))) {
        children.delete(children.toArray().indexOf(id), 1)
        blocks.blocks(doc).delete(id)
      }
      sources.forEach((source, at) => blocks.addBlock(doc, `picture${at}`, "affine:image", "note", { "prop:sourceId": source }))
    })
    return { result: undefined }
  }), () => true)
  held.release()
  await notes.close()
  expect(written).toHaveProperty("seq")
}

const onDisk = (note: string): string[] => {
  const folder = path.join(w.h.home, "human-notes", note)
  return fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []
}

describe("what a file is, and how it is sent", () => {
  const pictures: Array<[string, Buffer]> = [
    ["image/png", png("p")],
    ["image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1])],
    ["image/gif", Buffer.from("GIF89a-picture")],
    ["image/webp", Buffer.from("RIFF1234WEBPVP8 picture")],
    ["image/avif", Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from("ftypavif-picture")])],
  ]

  it.each(pictures)("shows %s in place, whatever its name and the upload call it", async (type, bytes) => {
    const note = sharedNote()
    const sent = await upload(w.op.cookie, note, bytes, "page.html", "text/html")
    expect(sent.status).toBe(201)
    expect(sent.body.file).toEqual({ source: sourceOf(bytes), name: "page.html", type, size: bytes.length })
    const got = await open(w.op.cookie, note, sourceOf(bytes))
    expect(got.status).toBe(200)
    expect(got.bytes).toEqual(bytes)
    expect(got.header("content-type")).toBe(type)
    expect(got.header("content-disposition")).toMatch(/^inline;/)
    expect(got.header("x-content-type-options")).toBe("nosniff")
    expect(got.header("content-security-policy")).toBe("default-src 'none'; sandbox")
    expect(got.header("cache-control")).toBe("no-store")
  })

  it.each([
    ["an SVG", Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`)],
    ["a page", Buffer.from("<!doctype html><script>alert(1)</script>")],
    ["a PDF", Buffer.from("%PDF-1.7 words")],
    ["another video in AVIF's box", Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom-film")])],
  ])("sends %s as a download, though its name and the upload call it a picture", async (_name, bytes) => {
    const note = sharedNote()
    const sent = await upload(w.op.cookie, note, bytes, "picture.png", "image/png")
    expect(sent.body.file.type).toBe("application/octet-stream")
    const got = await open(w.op.cookie, note, sourceOf(bytes))
    expect(got.header("content-type")).toBe("application/octet-stream")
    expect(got.header("content-disposition")).toBe(`attachment; filename="picture.png"`)
    expect(got.header("x-content-type-options")).toBe("nosniff")
    expect(got.header("content-security-policy")).toBe("default-src 'none'; sandbox")
  })

  it("takes 25 MB and no byte more, and nothing empty or not sent as a file", async () => {
    const note = sharedNote()
    const whole = Buffer.alloc(files.NOTE_FILE_MAX_BYTES, 7)
    expect((await upload(w.op.cookie, note, whole, "big.bin")).status).toBe(201)
    expect((await upload(w.op.cookie, note, Buffer.alloc(files.NOTE_FILE_MAX_BYTES + 1, 8), "bigger.bin")).status).toBe(413)
    expect((await upload(w.op.cookie, note, Buffer.alloc(0), "empty.bin")).status).toBe(400)
    const json = await w.h.request("POST", `/api/human-notes/${note}/files`, { cookie: w.op.cookie, body: { content: "aGVsbG8=" } })
    expect(json.status).toBe(400)
    expect(onDisk(note)).toHaveLength(1)
  }, 60_000)
})

describe("who may add a file and open one", () => {
  const bytes = png("who")
  let note: string
  beforeAll(async () => {
    note = sharedNote()
    expect((await upload(w.op.cookie, note, bytes)).status).toBe(201)
    await storeWith(note, sourceOf(bytes))
  })

  it("lets whoever may edit add one, and whoever may read open it", async () => {
    for (const cookie of [w.op.cookie, editor, reader]) {
      const got = await open(cookie, note, sourceOf(bytes))
      expect([got.status, got.bytes]).toEqual([200, bytes])
    }
    for (const cookie of [w.op.cookie, editor]) expect((await upload(cookie, note, png("more"))).status).toBe(201)
  })

  it("answers everybody else as it answers for a note that is not there, to the byte", async () => {
    const missing = "n999999999999999"
    const operatorChat = async (): Promise<Record<string, string>> => {
      const { createSession } = await import("../../../sessions/registry.js")
      const id = createSession({ engine: "claude", source: "web", sourceRef: "web:files", employee: "alice", people: ["@operator"], noteBehind: ["@operator"] } as never).id
      return {
        authorization: "Bearer unused", [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
      }
    }
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
    const askers: Array<[string, string | undefined, Record<string, string>]> = [
      ["another owner", w.eve.cookie, {}],
      ["a member the note is not shared with", stranger, {}],
      ["the gateway's own token", undefined, { authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the owner's browser with the gateway's token", w.op.cookie, { authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the operator's own chat", undefined, { ...(await operatorChat()), authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the owner's browser saying it is a chat", w.op.cookie, { [identity.CALLER_SESSION_HEADER]: "x" }],
      ["a page of another origin with the owner's cookie", w.op.cookie, { "sec-fetch-site": "same-site" }],
      ["nobody signed in", undefined, {}],
    ]
    for (const [who, cookie, headers] of askers) {
      const real = await open(cookie, note, sourceOf(bytes), headers)
      expect(real.status, who).toBeGreaterThanOrEqual(400)
      expect(real.bytes.includes(bytes), who).toBe(false)
      expect(answer(real), who).toEqual(answer(await open(cookie, missing, sourceOf(bytes), headers)))
      const add = (to: string) => w.h.request("POST", `/api/human-notes/${to}/files`, { cookie, headers, rawBody: form(png(`from ${who}`)) })
      const added = await add(note)
      expect(added.status, who).toBeGreaterThanOrEqual(400)
      expect(answer(added), who).toEqual(answer(await add(missing)))
    }
  })

  it("refuses a reader's upload as for a note that is not there", async () => {
    const before = onDisk(note)
    expect(answer(await upload(reader, note, png("reader's")))).toEqual(answer(await upload(reader, "n999999999999999", png("reader's"))))
    expect((await upload(reader, note, png("reader's"))).status).toBe(404)
    expect(onDisk(note)).toEqual(before)
  })

  it("answers an unknown file of a note one may read as an unknown note", async () => {
    const unknown = await open(w.op.cookie, "n999999999999999", sourceOf(bytes))
    expect(unknown.status).toBe(404)
    for (const source of [sourceOf(png("never sent")), "x", sourceOf(bytes).slice(0, -1), "..", `${"a".repeat(64)}`]) {
      expect(answer(await open(w.op.cookie, note, source)), source).toEqual(answer(unknown))
    }
  })

  it("closes to a person whose access is taken back, their own upload included", async () => {
    const other = sharedNote()
    expect((await upload(editor, other, png("mine"))).status).toBe(201)
    expect((await open(editor, other, sourceOf(png("mine")))).status).toBe(200)
    w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(other, w.moSlot)
    expect((await open(editor, other, sourceOf(png("mine")))).status).toBe(404)
  })

  it("gives a deleted note's files to its owner alone, and takes none", async () => {
    w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), note)
    try {
      expect((await open(w.op.cookie, note, sourceOf(bytes))).status).toBe(200)
      expect((await open(reader, note, sourceOf(bytes))).status).toBe(404)
      expect((await upload(w.op.cookie, note, png("late"))).status).toBe(404)
    } finally {
      w.h.db.prepare("UPDATE human_notes SET deleted_at = NULL WHERE id = ?").run(note)
    }
  })

  it("has neither route while Notes is off", async () => {
    const config = w.h.context.config as { gateway: { notesEnabled?: boolean } }
    config.gateway.notesEnabled = false
    try {
      for (const cookie of [w.op.cookie, editor]) {
        expect((await open(cookie, note, sourceOf(bytes))).status).toBe(404)
        expect((await upload(cookie, note, png("off"))).status).toBe(404)
      }
    } finally {
      delete config.gateway.notesEnabled
    }
  })

  it("stores nothing for somebody whose access went while the file was on its way", async () => {
    const other = sharedNote()
    const url = `/api/human-notes/${other}/files`
    const boundary = "neutral-boundary"
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="a.png"\r\n\r\n`))
        await released
        controller.enqueue(Buffer.concat([png("slow"), Buffer.from(`\r\n--${boundary}--\r\n`)]))
        controller.close()
      },
    })
    const reading = w.h.bodyReadStarted(url)
    const sent = fetch(`${w.h.baseUrl}${url}`, {
      method: "POST", body, duplex: "half",
      headers: { cookie: editor, "content-type": `multipart/form-data; boundary=${boundary}` },
    } as RequestInit)
    await reading
    w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(other, w.moSlot)
    release()
    expect((await sent).status).toBe(404)
    expect(onDisk(other)).toEqual([])
  })
})

describe("how much one person may have waiting for a note", () => {
  /** Rows as that many uploads by `person` would leave, without their bytes. */
  function waiting(person: string, note: string, count: number, size: number, at = new Date()): void {
    for (let n = 0; n < count; n++) {
      const key = createHash("sha256").update(`${person} ${note} ${n} ${size}`).digest("hex")
      w.h.db.prepare("INSERT INTO human_note_files VALUES (?, ?, 'f', 'application/octet-stream', ?)").run(note, key, size)
      w.h.db.prepare("INSERT INTO human_note_uploads VALUES (?, ?, ?, ?)").run(note, key, person, at.toISOString())
    }
  }
  const forget = (note: string): void => files.removeNoteFiles(w.h.db, w.h.home, note)
  // What earlier tests uploaded and never stored waits too, so each of these starts with nothing waiting.
  beforeEach(() => void w.h.db.prepare("DELETE FROM human_note_uploads").run())

  it("refuses the 201st file in plain words, over all notes, and takes the same file again and another person's", async () => {
    const [full, other] = [sharedNote(), sharedNote()]
    try {
      expect((await upload(editor, full, png("first"))).status).toBe(201)
      waiting(w.moSlot, full, 199, 1)
      const refused = await upload(editor, other, png("one too many"))
      expect([refused.status, refused.body.error]).toEqual([429, expect.stringContaining("at most 200 files and 500 MB at a time")])
      expect(onDisk(other)).toEqual([])
      expect((await upload(editor, full, png("first"))).status).toBe(201)
      expect((await upload(w.op.cookie, other, png("one too many"))).status).toBe(201)
      // One that is put in a note no longer waits.
      await storeWith(full, sourceOf(png("first")))
      expect((await upload(editor, other, png("room again"))).status).toBe(201)
    } finally {
      forget(full)
      forget(other)
    }
  })

  it("refuses what would take them past 500 MB, and counts nothing that has waited a day", async () => {
    const note = sharedNote()
    const bytes = png("by size")
    try {
      waiting(w.moSlot, note, 1, files.NOTE_WAITING_MAX.bytes - bytes.length + 1)
      expect((await upload(editor, note, bytes)).status).toBe(429)
      w.h.db.prepare("UPDATE human_note_uploads SET at = ? WHERE note_id = ?").run(new Date(Date.now() - DAY - 1000).toISOString(), note)
      expect((await upload(editor, note, bytes)).status).toBe(201)
      forget(note)
      waiting(w.moSlot, note, 1, files.NOTE_WAITING_MAX.bytes - bytes.length)
      expect((await upload(editor, note, bytes)).status).toBe(201)
    } finally {
      forget(note)
    }
  })

  it("holds a copy to the same limit", async () => {
    const [from, to] = [sharedNote(), sharedNote()]
    await upload(w.op.cookie, from, png("to copy"))
    try {
      waiting(w.moSlot, to, files.NOTE_WAITING_MAX.files, 1)
      expect(() => files.copyNoteFile(w.h.db, w.h.home, { from, to, source: sourceOf(png("to copy")), person: w.moSlot }))
        .toThrow(files.WaitingFull)
    } finally {
      forget(to)
    }
  })

  it.each([
    ["writing the bytes", (): void => {
      vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => { throw Object.assign(new Error("full"), { code: "ENOSPC" }) })
    }],
    ["recording them", (): void => {
      w.h.db.exec("CREATE TEMP TRIGGER full BEFORE INSERT ON human_note_uploads BEGIN SELECT RAISE(ABORT, 'full'); END")
    }],
  ])("leaves nothing of an upload that fails while %s", async (when, breaks) => {
    const note = sharedNote()
    breaks()
    try {
      const failed = await upload(w.op.cookie, note, png("no room"))
      expect(failed.status).toBe(when === "writing the bytes" ? 507 : 500)
    } finally {
      vi.restoreAllMocks()
      w.h.db.exec("DROP TRIGGER IF EXISTS temp.full")
    }
    expect(fs.existsSync(path.join(w.h.home, "human-notes", note))).toBe(false)
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_files WHERE note_id = ?").pluck().get(note)).toBe(0)
    expect((await upload(w.op.cookie, note, png("no room"))).status).toBe(201)
  })
})

const bytes = png("just removed")
const by = { person: "@operator" }

/** A note with the picture uploaded and stored in it, then taken out in the same second: the list still names it. */
async function justRemoved(faults: Parameters<typeof helper.testNotes>[1] = {}, helpers: Running[] = []) {
  const note = sharedNote()
  await upload(w.op.cookie, note, bytes)
  const notes = helper.testNotes(w.h.db, faults, helpers)
  const held = notes.open(note)
  await held.write(by, helper.writing((doc) => {
    blocks.writeStart(doc)
    blocks.addBlock(doc, "picture", "affine:image", "note", { "prop:sourceId": sourceOf(bytes) })
    return { result: undefined }
  }), () => true)
  await held.write(by, helper.writing((doc) => {
    doc.transact(() => {
      blocks.children(doc, "note").delete(0, blocks.children(doc, "note").length)
      blocks.blocks(doc).delete("picture")
    })
    return { result: undefined }
  }), () => true)
  return { note, notes, held }
}

/** Gives the member who is on no note access from `since`, as sharing does with what `cut` hands it. */
const addStranger = (note: string) => (since: string): void => void w.h.db
  .prepare("INSERT OR REPLACE INTO human_note_people (note_id, person, role, since) VALUES (?, ?, 'read', ?)")
  .run(note, slotOf("sid@example.test"), since)

/** Added a moment from now, so that no version kept so far is theirs to see. */
const addedNow = (note: string): void => addStranger(note)(new Date(Date.now() + 1).toISOString())

const status = async (cookie: string, note: string): Promise<number> => (await open(cookie, note, sourceOf(bytes))).status

describe("the list of files before somebody is given access", () => {
  it("is brought up to date by one call, which answers once it is stored", async () => {
    const { note, notes, held } = await justRemoved()
    try {
      // For somebody who sees no version with it, the list alone decides.
      addedNow(note)
      // The words are read at most once a second, so they would still be given it.
      expect(await status(stranger, note)).toBe(200)
      expect(await held.recordFiles(by)).toEqual({ recorded: true })
      expect(await status(stranger, note)).toBe(404)
      expect(await held.recordFiles(by)).toEqual({ recorded: true })
    } finally {
      held.release()
      await notes.close()
    }
  })

  it("is not said to be up to date while the helper cannot read the note", async () => {
    let dead = false
    const { note, notes, held } = await justRemoved({ dies: () => (dead ? { how: "crash" as const } : undefined) })
    dead = true
    try {
      expect(await held.recordFiles(by)).toEqual({ refused: expect.any(String) })
      // Those who have access already are served what the list has.
      expect((await open(reader, note, sourceOf(bytes))).status).toBe(200)
    } finally {
      dead = false
      held.release()
      await notes.close()
    }
  })
})

describe("files and the history", () => {
  it("has the list up to date by the time access is given", async () => {
    const { note, notes, held } = await justRemoved()
    const behind = () => w.h.db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(note)
    try {
      expect(behind()).toBe(1)
      let given: unknown
      await held.cut(by, () => void (given = behind()))
      expect(given).toBe(0)
    } finally {
      held.release()
      await notes.close()
    }
  })

  it("keeps a file only a version holds, however long ago it was uploaded", async () => {
    const note = sharedNote()
    await upload(w.op.cookie, note, bytes)
    w.h.db.prepare("INSERT INTO human_note_versions (id, note_id, at, state, files) VALUES ('held', ?, ?, x'00', ?)")
      .run(note, new Date().toISOString(), JSON.stringify([createHash("sha256").update(bytes).digest("hex")]))
    files.sweepNoteFiles(w.h.db, w.h.home, Date.now() + 2 * DAY)
    expect(onDisk(note)).toHaveLength(1)
    w.h.db.prepare("DELETE FROM human_note_versions WHERE note_id = ?").run(note)
    files.sweepNoteFiles(w.h.db, w.h.home, Date.now() + 2 * DAY)
    expect(onDisk(note)).toEqual([])
  })

  it("shows the history from the earliest of a person's slots that is on the note, and to its owner all of it", async () => {
    const { historyFrom } = await import("../access.js")
    const note = sharedNote()
    const add = w.h.db.prepare("INSERT OR REPLACE INTO human_note_people (note_id, person, role, since) VALUES (?, ?, 'read', ?)")
    add.run(note, "one", "2002")
    add.run(note, "two", "2001")
    expect(historyFrom(w.h.db, ["one", "two"], note)).toBe("2001")
    expect(historyFrom(w.h.db, ["nobody"], note)).toBeUndefined()
    expect(historyFrom(w.h.db, [w.moSlot, "@operator"], note)).toBe("")
  })

  it("does not give a picture just taken out to somebody added next, and keeps it for those who see its version", async () => {
    const { note, notes, held } = await justRemoved()
    try {
      expect(await held.cut(by, addStranger(note))).toEqual({ since: expect.any(String) })
      expect(await status(stranger, note)).toBe(404)
      // The owner sees every version, and the one kept before the removal holds it.
      expect(await status(w.op.cookie, note)).toBe(200)
    } finally {
      held.release()
      await notes.close()
    }
  })

  it("gives a picture to somebody who sees a version from their time that holds it", async () => {
    const { note, notes, held } = await justRemoved()
    try {
      await held.cut(by, () => {})
      const [first] = held.versions(() => true, FROM_THE_START)!
      await held.restore(first.id, by, () => true, FROM_THE_START)
      await held.cut(by, addStranger(note))
      const [change] = held.changes(() => true, FROM_THE_START)!.filter((one) => one.kind === "restore")
      await held.undo(change.id, by, () => true, FROM_THE_START)
      expect(await held.recordFiles(by)).toEqual({ recorded: true })
      expect(await status(stranger, note)).toBe(200)
    } finally {
      held.release()
      await notes.close()
    }
  })

  it("has a version kept of the stored bytes hold the files the note was recorded with", async () => {
    const { ChangeRecorder } = await import("../change-record.js")
    const note = sharedNote()
    await upload(w.op.cookie, note, bytes)
    await storeWith(note, sourceOf(bytes))
    const notes = helper.testNotes(w.h.db)
    const held = notes.open(note)
    const broken = vi.spyOn(ChangeRecorder.prototype, "add").mockImplementationOnce(() => {
      throw new Error("broken recorder")
    })
    try {
      await held.write(by, helper.writing((doc) => {
        blocks.children(doc, "note").delete(0, 1)
        blocks.blocks(doc).delete("picture0")
        return { result: undefined }
      }), () => true)
      await held.recordFiles(by)
      const lost = held.changes(() => true, FROM_THE_START)!.at(-1)!
      const version = w.h.db.prepare("SELECT parts, files FROM human_note_versions WHERE id = ?").get(lost.version) as
        { parts: string; files: string }
      expect(version.parts).not.toBeNull()
      expect(JSON.parse(version.files)).toHaveLength(1)
      expect(await status(w.op.cookie, note)).toBe(200)
    } finally {
      broken.mockRestore()
      held.release()
      await notes.close()
    }
  })

  it("is not shared while it cannot be opened and its list is behind, and is again once restored", async () => {
    let dead: "crash" | "slow" | undefined
    const helpers: Running[] = []
    const { note, notes, held } = await justRemoved({
      dies: (message) => (dead && (dead === "crash" || message.kind === "load") ? { how: dead } : undefined),
    }, helpers)
    const behind = () => w.h.db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(note)
    try {
      const [version] = held.versions(() => true, FROM_THE_START)!
      dead = "slow"
      helpers.at(-1)!.end("crash")
      for (let i = 0; i < 3; i++) await held.stateVector(by)
      expect(await held.stateVector(by)).toEqual({ refused: "closed" })
      expect(behind()).toBe(1)

      const give = vi.fn(addStranger(note))
      expect(await held.cut(by, give)).toEqual({ refused: "closed" })
      expect(give).not.toHaveBeenCalled()
      expect(await status(stranger, note)).toBe(404)

      dead = undefined
      await held.restore(version.id, by, () => true, FROM_THE_START)
      expect(behind()).toBe(0)
      expect(await held.cut(by, give)).toEqual({ since: expect.any(String) })
    } finally {
      dead = undefined
      held.release()
      await notes.close()
    }
  })
})

describe("which files a note has", () => {
  it("shows a new file to whoever uploaded it alone, until the note is stored with it", async () => {
    const note = sharedNote()
    const bytes = png("new")
    expect((await upload(editor, note, bytes)).status).toBe(201)
    expect((await open(editor, note, sourceOf(bytes))).status).toBe(200)
    for (const cookie of [w.op.cookie, reader]) expect((await open(cookie, note, sourceOf(bytes))).status).toBe(404)
    await storeWith(note, sourceOf(bytes))
    for (const cookie of [editor, w.op.cookie, reader]) expect((await open(cookie, note, sourceOf(bytes))).status).toBe(200)
  })

  it("gives a file taken out of the note to those who see a version that holds it, and to nobody else", async () => {
    const note = sharedNote()
    const bytes = png("taken out")
    await upload(editor, note, bytes)
    await storeWith(note, sourceOf(bytes))
    await storeWith(note)
    // A version was kept before it was taken out, and these see it.
    for (const cookie of [reader, w.op.cookie, editor]) expect((await open(cookie, note, sourceOf(bytes))).status).toBe(200)
    addStranger(note)(new Date(Date.now() + 1).toISOString())
    expect((await open(stranger, note, sourceOf(bytes))).status).toBe(404)
    expect(onDisk(note)).toHaveLength(1)
    // Sent again, it is a new upload: its sender sees it, and no newcomer until the note holds it.
    await upload(w.op.cookie, note, bytes)
    expect((await open(w.op.cookie, note, sourceOf(bytes))).status).toBe(200)
    expect((await open(stranger, note, sourceOf(bytes))).status).toBe(404)
  })

  it("records a file the note was stored with before its bytes arrived", async () => {
    const note = sharedNote()
    const bytes = png("block first")
    await storeWith(note, sourceOf(bytes))
    await upload(editor, note, bytes)
    expect((await open(reader, note, sourceOf(bytes))).status).toBe(200)
  })

  it("lists the sources of a document, once each", async () => {
    const { fileSources } = await import("../file-sources.js")
    const Y = await import("yjs")
    const doc = new Y.Doc()
    blocks.writeStart(doc)
    blocks.addBlock(doc, "a", "affine:image", "note", { "prop:sourceId": "second" })
    blocks.addBlock(doc, "b", "affine:attachment", "note", { "prop:sourceId": "first" })
    blocks.addBlock(doc, "c", "affine:image", "surface", { "prop:sourceId": "second" })
    blocks.addBlock(doc, "d", "affine:image", "note", { "prop:sourceId": "" })
    expect(fileSources(doc)).toEqual(["first", "second"])
  })
})

describe("what two notes hold, and what goes", () => {
  it("gives each note its own of the same picture, and removing one leaves the other", async () => {
    const [one, two] = [sharedNote(), sharedNote()]
    const bytes = png("twice")
    for (const note of [one, two]) {
      await upload(w.op.cookie, note, bytes)
      await storeWith(note, sourceOf(bytes))
    }
    files.removeNoteFiles(w.h.db, w.h.home, one)
    expect((await open(w.op.cookie, one, sourceOf(bytes))).status).toBe(404)
    expect(onDisk(one)).toEqual([])
    expect((await open(w.op.cookie, two, sourceOf(bytes))).bytes).toEqual(bytes)
  })

  it("copies a file to another note, for the person who copied it until that note is stored", async () => {
    const [from, to] = [sharedNote(), sharedNote()]
    const bytes = png("copied")
    await upload(w.op.cookie, from, bytes, "kept-name.png")
    await storeWith(from, sourceOf(bytes))
    expect(files.copyNoteFile(w.h.db, w.h.home, { from, to, source: sourceOf(bytes), person: w.moSlot })).toBe(true)
    expect((await open(editor, to, sourceOf(bytes))).header("content-disposition")).toBe(`inline; filename="kept-name.png"`)
    expect((await open(reader, to, sourceOf(bytes))).status).toBe(404)
    files.removeNoteFiles(w.h.db, w.h.home, from)
    expect((await open(editor, to, sourceOf(bytes))).status).toBe(200)
    expect(files.copyNoteFile(w.h.db, w.h.home, { from, to, source: sourceOf(bytes), person: w.moSlot })).toBe(false)
  })

  it("drops an upload that never got into a note after a day, and keeps one that did", async () => {
    const note = sharedNote()
    const [never, was, is] = [png("never placed"), png("was placed"), png("is placed")]
    for (const bytes of [never, was, is]) await upload(w.op.cookie, note, bytes)
    await storeWith(note, sourceOf(was), sourceOf(is))
    await storeWith(note, sourceOf(is))
    files.sweepNoteFiles(w.h.db, w.h.home, Date.now() + DAY - 60_000)
    expect(onDisk(note)).toHaveLength(3)
    // A day on, it is refused before the sweep has come round.
    w.h.db.prepare("UPDATE human_note_uploads SET at = ? WHERE note_id = ?").run(new Date(Date.now() - DAY - 1000).toISOString(), note)
    expect((await open(w.op.cookie, note, sourceOf(never))).status).toBe(404)
    files.sweepNoteFiles(w.h.db, w.h.home)
    const hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
    expect(onDisk(note)).toEqual([hex(was), hex(is)].sort())
    expect(w.h.db.prepare("SELECT sha256 FROM human_note_files WHERE note_id = ? ORDER BY 1").pluck().all(note)).toEqual([hex(was), hex(is)].sort())
    expect((await open(w.op.cookie, note, sourceOf(is))).status).toBe(200)
  })

  it("keeps every upload of a note whose words are still to be read", async () => {
    const note = sharedNote()
    await upload(w.op.cookie, note, png("not yet read"))
    w.h.db.prepare("UPDATE human_notes SET words_behind = 1 WHERE id = ?").run(note)
    files.sweepNoteFiles(w.h.db, w.h.home, Date.now() + 2 * DAY)
    expect(onDisk(note)).toHaveLength(1)
  })

  it("drops a purged note's files, and what a killed gateway left half done", async () => {
    const [gone, kept] = [sharedNote(), sharedNote()]
    for (const note of [gone, kept]) {
      await upload(w.op.cookie, note, png("purge me"))
      await storeWith(note, sourceOf(png("purge me")))
    }
    const folder = path.join(w.h.home, "human-notes", kept)
    const old = new Date(Date.now() - 2 * DAY)
    for (const name of [`${"0".repeat(64)}.abc123.tmp`, "1".repeat(64)]) {
      fs.writeFileSync(path.join(folder, name), "half")
      fs.utimesSync(path.join(folder, name), old, old)
    }
    fs.writeFileSync(path.join(folder, "2".repeat(64)), "just written")
    const unknown = path.join(w.h.home, "human-notes", "n888888888888888")
    fs.mkdirSync(unknown)
    w.h.db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), gone)
    files.sweepNoteFiles(w.h.db, w.h.home)
    expect(fs.existsSync(path.join(w.h.home, "human-notes", gone))).toBe(false)
    expect(w.h.db.prepare("SELECT count(*) FROM human_note_files WHERE note_id = ?").pluck().get(gone)).toBe(0)
    expect(onDisk(kept)).toEqual(["2".repeat(64), createHash("sha256").update(png("purge me")).digest("hex")].sort())
    // A folder this database has no note for is not its to remove.
    expect(fs.existsSync(unknown)).toBe(true)
  })

  // Permissions do not hold root back, and Windows has none of this kind.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("goes on past a folder it cannot remove", async () => {
    const [stuck, next] = [sharedNote(), sharedNote()].sort() as [string, string]
    for (const note of [stuck, next]) {
      await upload(w.op.cookie, note, png(`purged ${note}`))
      w.h.db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), note)
    }
    const folder = path.join(w.h.home, "human-notes", stuck)
    fs.chmodSync(folder, 0o500)
    try {
      files.sweepNoteFiles(w.h.db, w.h.home)
      expect(onDisk(stuck)).toHaveLength(1)
      expect(fs.existsSync(path.join(w.h.home, "human-notes", next))).toBe(false)
    } finally {
      fs.chmodSync(folder, 0o700)
    }
    files.sweepNoteFiles(w.h.db, w.h.home)
    expect(fs.existsSync(folder)).toBe(false)
  })

  it("keeps the name a file was first sent under, for whoever downloads it", async () => {
    const note = sharedNote()
    const bytes = Buffer.from("%PDF-1.7 the same words")
    await upload(w.op.cookie, note, bytes, "minutes.pdf")
    const again = await upload(editor, note, bytes, "something else.pdf")
    // Answered with the name the download has, so the block says the same.
    expect(again.body.file.name).toBe("minutes.pdf")
    await storeWith(note, sourceOf(bytes))
    expect((await open(w.op.cookie, note, sourceOf(bytes))).header("content-disposition")).toBe(`attachment; filename="minutes.pdf"`)
  })

  it("cuts a long name short before its extension", async () => {
    const note = sharedNote()
    const long = await upload(w.op.cookie, note, png("long name"), `${"a".repeat(300)}.png`)
    expect(long.body.file.name).toBe(`${"a".repeat(196)}.png`)
    const dotted = await upload(w.op.cookie, note, png("long tail"), `v1.${"b".repeat(300)}`)
    expect(dotted.body.file.name).toBe(`v1.${"b".repeat(197)}`)
  })

  it("puts right a file that was cut short under its real name, when it is sent again", async () => {
    const note = sharedNote()
    const bytes = png("cut short")
    await upload(w.op.cookie, note, bytes)
    fs.truncateSync(path.join(w.h.home, "human-notes", note, createHash("sha256").update(bytes).digest("hex")), 3)
    expect((await open(w.op.cookie, note, sourceOf(bytes))).status).toBe(404)
    await upload(w.op.cookie, note, bytes)
    expect((await open(w.op.cookie, note, sourceOf(bytes))).bytes).toEqual(bytes)
  })

  it("never lets the gateway read a note's file for somebody who names its path", async () => {
    const note = sharedNote()
    const bytes = png("by path")
    await upload(w.op.cookie, note, bytes)
    const file = path.join(w.h.home, "human-notes", note, createHash("sha256").update(bytes).digest("hex"))
    const { assessFileRead } = await import("../../../shared/file-read-policy.js")
    expect(assessFileRead(file, { hundredfoldHome: w.h.home })).toEqual({ allowed: false, reason: "Refusing to read the files of people's notes" })
  })
})

describe("a backup", () => {
  it("brings the pictures back, and the restored gateway gives them to whoever may read them", async () => {
    const note = sharedNote()
    const bytes = png("backed up")
    await upload(editor, note, bytes)
    await storeWith(note, sourceOf(bytes))
    const home = w.h.home
    fs.writeFileSync(path.join(home, "config.yaml"), "gateway: {}\nengines:\n  default: claude\n  claude: { bin: claude, model: sonnet }\n")
    fs.mkdirSync(path.join(home, "secrets"), { recursive: true })
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-files-backup-"))
    const { createSnapshot } = await import("../../../backup/snapshot.js")
    const { restoreSnapshot } = await import("../../../backup/restore.js")
    const report = await createSnapshot({ name: "alpha", home }, path.join(root, "backups"), new Date())
    expect(report.error).toBeUndefined()
    const restored = path.join(root, "restored")
    await restoreSnapshot({ snapshot: report.path, home: restored })

    // A second gateway, on the restored home alone.
    const before = process.env.HUNDREDFOLD_HOME
    vi.resetModules()
    // The harness sets a home of its own as it is first read, so it is read before this one is named.
    await import("../../../accounts/__tests__/accounts-harness.js")
    process.env.HUNDREDFOLD_HOME = restored
    const { startWorld, signIn } = await import("../../../accounts/__tests__/operator-world.js")
    const again = await startWorld()
    try {
      expect(again.home).toBe(restored)
      const cookie = await signIn(again, w.op)
      const got = await again.request("GET", `/api/human-notes/${note}/files/${sourceOf(bytes)}`, { cookie })
      expect([got.status, got.bytes, got.header("content-type")]).toEqual([200, bytes, "image/png"])
    } finally {
      await again.close()
      process.env.HUNDREDFOLD_HOME = before
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})
