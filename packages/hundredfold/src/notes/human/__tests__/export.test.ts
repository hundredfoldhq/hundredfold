import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { inflateRawSync } from "node:zlib"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import type { AccessWorld, NoteOpts } from "./access-world.js"

/**
 * T053 (specs/025-notes-canvas, FR-012, FR-032, SC-008): a note as a download, asked of a real gateway with its own port
 * and a temporary home, and unpacked here.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-export-"))

let w: AccessWorld
let world: typeof import("./access-world.js")
let files: typeof import("../files.js")
let helper: typeof import("./in-process.js")
let blocks: typeof import("./live-world.js")
let markdown: typeof import("../markdown/index.js")
let note: typeof import("../markdown/note.js")
let identity: typeof import("../../../mcp/identity.js")

let reader: string
let editor: string
let stranger: string

beforeAll(async () => {
  world = await import("./access-world.js")
  w = await world.startAccessWorld()
  files = await import("../files.js")
  helper = await import("./in-process.js")
  blocks = await import("./live-world.js")
  markdown = await import("../markdown/index.js")
  note = await import("../markdown/note.js")
  identity = await import("../../../mcp/identity.js")
  // The gateway's helper, run here rather than as a process of its own.
  w.h.context.humanNotes = helper.testNotes(w.h.db)
  editor = w.mo.cookie
  reader = (await w.h.join("rae@example.test", "viewer")).cookie
  stranger = (await w.h.join("sid@example.test", "viewer")).cookie
}, 120_000)

afterAll(async () => {
  await w?.h.context.humanNotes?.close()
  await w?.h.close()
})

const slotOf = (email: string): string => `user:${w.h.db.prepare("SELECT id FROM users WHERE email = ?").pluck().get(email) as string}`
const sharedNote = (opts: NoteOpts = {}): string =>
  world.makeNote(w.h, { edit: [w.moSlot], read: [slotOf("rae@example.test")], ...opts })

const png = (tail: string): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)])
const keep = (noteId: string, bytes: Buffer, name: string): string =>
  files.storeNoteFile(w.h.db, w.h.home, { noteId, bytes, name, person: "@operator" })!.source

/** Writes a note's document as the app and agents leave one, and stores it. */
async function store(noteId: string, work: (doc: Y.Doc) => void): Promise<void> {
  const held = w.h.context.humanNotes!.open(noteId)
  const written = await held.write({ person: "@operator" }, helper.writing((doc) => {
    work(doc)
    return { result: undefined }
  }), () => true)
  await held.recordFiles({ person: "@operator" })
  held.release()
  expect(written).toHaveProperty("seq")
}

const write = (doc: Y.Doc, title: string, text: string): void =>
  markdown.writeNote(doc, { title, markdown: text }, { fileAddress: (source) => source })

/** A picture or file block, on the page, in a card or straight on the canvas. */
function put(doc: Y.Doc, id: string, flavour: "image" | "attachment", parent: string, props: Record<string, unknown>): void {
  blocks.addBlock(doc, id, `affine:${flavour}`, parent, props)
}

const pageCard = (doc: Y.Doc): string => note.idOf(note.pageNotes(doc)[0]!)

const ask = (cookie: string | undefined, noteId: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${w.h.baseUrl}/api/human-notes/${noteId}/export`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })

/** The entries of a zip, by name, as its directory lists them, and into `packed` how each is held. */
function unzipped(zip: Buffer, packing = new Map<string, number>()): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  expect(end).toBeGreaterThanOrEqual(0)
  const entries = new Map<string, Buffer>()
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const [method, packed, nameLength, extra, comment, local] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20),
      zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)]
    const name = zip.toString("utf-8", at + 46, at + 46 + nameLength)
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
    const held = zip.subarray(start, start + packed)
    entries.set(name, method === 8 ? inflateRawSync(held) : Buffer.from(held))
    packing.set(name, method)
    at += 46 + nameLength + extra + comment
  }
  return entries
}

async function exported(cookie: string, noteId: string): Promise<{ text: string; entries: Map<string, Buffer>; reply: Response }> {
  const reply = await ask(cookie, noteId)
  expect(reply.status).toBe(200)
  const entries = unzipped(Buffer.from(await reply.arrayBuffer()))
  const [name] = [...entries.keys()].filter((one) => one.endsWith(".md"))
  return { text: entries.get(name!)!.toString("utf-8"), entries, reply }
}

/** Where every picture and link of the text that stays inside the zip points. */
const inside = (text: string): string[] => [...text.matchAll(/\]\(<?((?:pictures|files)\/[^)>]*)>?\)/g)].map((found) => found[1]!)

describe("the zip of a note", () => {
  const onPage = png("on-page"), inCard = png("in-card"), onCanvas = png("on-canvas"), report = Buffer.from("%PDF-1.4 report")
  const huge = png("x".repeat(3 * 1024 * 1024)), gone = png("gone"), removed = png("removed")
  let noteId: string
  let out: Awaited<ReturnType<typeof exported>>

  beforeAll(async () => {
    noteId = sharedNote()
    const s = {
      onPage: keep(noteId, onPage, "Team photo.png"), inCard: keep(noteId, inCard, "team photo.PNG"),
      onCanvas: keep(noteId, onCanvas, "../../etc/passwd"), report: keep(noteId, report, "Q3 report (final).pdf"),
      huge: keep(noteId, huge, "con.png"), gone: keep(noteId, gone, "lost.png"), removed: keep(noteId, removed, "earlier-draft.png"),
    }
    await store(noteId, (doc) => {
      write(doc, "Launch: plan / week 1?", [
        "Pears are ordered.", "", "![from away](https://example.test/far.png)", "",
        "```canvas", "card a1: Apricots on the side", "arrow page -> a1: then", "```",
      ].join("\n"))
      const page = pageCard(doc)
      const card = note.idOf(note.cardNotes(doc)[0]!)
      put(doc, "p1", "image", page, { "prop:sourceId": s.onPage, "prop:caption": "Everyone at the orchard" })
      put(doc, "p2", "image", card, { "prop:sourceId": s.inCard, "prop:caption": "Crates" })
      const surface = note.surfaceOf(doc)!.get("sys:id") as string
      put(doc, "p4", "image", surface, { "prop:sourceId": s.onCanvas, "prop:caption": "Loose on the canvas" })
      put(doc, "f1", "attachment", page, { "prop:sourceId": s.report, "prop:name": "Q3 report" })
      put(doc, "p5", "image", page, { "prop:sourceId": s.huge, "prop:caption": "Big one" })
      put(doc, "p6", "image", page, { "prop:sourceId": s.gone, "prop:caption": "The plum tree" })
      const linking = new Y.Text()
      linking.insert(0, "See the figures", { link: `/api/human-notes/${noteId}/files/${encodeURIComponent(s.report)}#file` })
      blocks.addBlock(doc, "l1", "affine:paragraph", page, { "prop:type": "text", "prop:text": linking })
    })
    fs.rmSync(path.join(w.h.home, "human-notes", noteId, createHash("sha256").update(gone).digest("hex")))
    out = await exported(editor, noteId)
  }, 60_000)

  it("is sent as a download that nothing keeps, under the note's title made plain", () => {
    expect(out.reply.headers.get("content-type")).toBe("application/zip")
    expect(out.reply.headers.get("cache-control")).toBe("no-store")
    expect(out.reply.headers.get("content-disposition")).toContain(`filename="Launch- plan - week 1-.zip"`)
    expect([...out.entries.keys()]).toContain("Launch- plan - week 1-.md")
  })

  it("holds the pictures and files the note has now, byte for byte, and no others", () => {
    const held = [...out.entries].filter(([name]) => !name.endsWith(".md"))
    expect(held.map(([name]) => name).sort()).toEqual([
      "files/Q3-report-final.pdf", "pictures/Team-photo.png", "pictures/_con.png", "pictures/etc-passwd.png",
      "pictures/team-photo-2.PNG",
    ])
    const bytes = new Map(held)
    for (const [name, was] of [["pictures/Team-photo.png", onPage], ["pictures/team-photo-2.PNG", inCard],
      ["pictures/etc-passwd.png", onCanvas], ["pictures/_con.png", huge], ["files/Q3-report-final.pdf", report]] as const) {
      expect(bytes.get(name)!.equals(was), name).toBe(true)
    }
    expect(out.text).not.toContain("earlier-draft")
    for (const name of out.entries.keys()) expect(name).not.toMatch(/(^|\/)\.\.?(\/|$)|^\/|\\/)
  })

  it("puts pictures in as they are", async () => {
    const packing = new Map<string, number>()
    unzipped(Buffer.from(await (await ask(editor, noteId)).arrayBuffer()), packing)
    for (const [name, method] of packing) expect(method, name).toBe(name.startsWith("files/") ? 8 : 0)
  })

  it("links each from the text, with links that work once it is unpacked", () => {
    const linked = inside(out.text)
    for (const path of linked) expect([...out.entries.keys()], path).toContain(path)
    for (const name of out.entries.keys()) if (!name.endsWith(".md")) expect(linked, name).toContain(name)
    expect(out.text).toContain("![Everyone at the orchard](pictures/Team-photo.png)")
    expect(out.text).toContain("[Q3 report](files/Q3-report-final.pdf)")
    expect(out.text).toContain("[See the figures](files/Q3-report-final.pdf)")
    expect(out.text).toContain("![from away](https://example.test/far.png)")
    expect(out.text).not.toContain("/api/human-notes/")
  })

  it("has every word of the page and of the canvas, and names the picture that is gone", () => {
    for (const words of ["# Launch: plan / week 1?", "Pears are ordered.", "See the figures", "Apricots on the side",
      "then", "Loose on the canvas", "Crates", "Missing picture: The plum tree"]) {
      expect(out.text).toContain(words)
    }
  })

  it("is the same for whoever may only read it", async () => {
    const theirs = await exported(reader, noteId)
    expect(theirs.text).toBe(out.text)
    expect([...theirs.entries.keys()]).toEqual([...out.entries.keys()])
  })

  it("does not change the note", async () => {
    const stored = (): unknown => w.h.db.prepare("SELECT updated_at, updated_by FROM human_notes WHERE id = ?").get(noteId)
    const before = stored()
    await exported(editor, noteId)
    expect(stored()).toEqual(before)
  })

  // Permissions do not hold root back, and Windows has none of this kind.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is cut off, not ended, when a picture cannot be read to its end", async () => {
    const shut = sharedNote(), bytes = png("unreadable")
    const source = keep(shut, bytes, "shut.png")
    await store(shut, (doc) => {
      write(doc, "Shut", "Words.")
      put(doc, "p1", "image", pageCard(doc), { "prop:sourceId": source, "prop:caption": "Shut" })
    })
    fs.chmodSync(path.join(w.h.home, "human-notes", shut, createHash("sha256").update(bytes).digest("hex")), 0)
    await expect(ask(editor, shut).then((reply) => reply.arrayBuffer())).rejects.toThrow()
  })
})

const written = async (opts: NoteOpts = {}): Promise<string> => {
  const noteId = sharedNote(opts)
  await store(noteId, (doc) => write(doc, "Quinces", "Nine jars."))
  return noteId
}

const gone = (noteId: string, bytes: Buffer): void =>
  fs.rmSync(path.join(w.h.home, "human-notes", noteId, createHash("sha256").update(bytes).digest("hex")))

describe("what is in it when the text cannot carry everything", () => {
  it("names what is gone by the name it was stored under, and keeps the rest of the text round a link to it", async () => {
    const noteId = sharedNote(), picture = png("pear"), figures = Buffer.from("%PDF-1.4 figures")
    const source = { picture: keep(noteId, picture, "Pear tree.png"), figures: keep(noteId, figures, "figures.pdf") }
    await store(noteId, (doc) => {
      write(doc, "Orchard", "Words.")
      put(doc, "p1", "image", pageCard(doc), { "prop:sourceId": source.picture })
      put(doc, "f1", "attachment", pageCard(doc), { "prop:sourceId": source.figures })
      // A source is whatever a page wrote there, and no name is looked up for a word every object has.
      put(doc, "p2", "image", pageCard(doc), { "prop:sourceId": "constructor" })
      const text = new Y.Text()
      const runs: Array<[string, Record<string, unknown>]> = [
        ["See the ", {}], ["figures", { link: `/api/human-notes/${noteId}/files/${encodeURIComponent(source.figures)}#file` }],
        [" and the ", {}], ["supplier", { link: "https://example.test/supplier" }], [" in ", {}], ["bold", { bold: true }],
      ]
      // Its length is not there to be read until it is in the document.
      let end = 0
      for (const [words, marks] of runs) {
        text.insert(end, words, marks)
        end += words.length
      }
      blocks.addBlock(doc, "l1", "affine:paragraph", pageCard(doc), { "prop:type": "text", "prop:text": text })
    })
    gone(noteId, picture)
    gone(noteId, figures)
    const { text } = await exported(editor, noteId)
    expect(text).toContain("Missing picture: Pear tree.png")
    expect(text).toContain("Missing file: figures.pdf")
    expect(text).not.toContain("native code")
    expect(text).toContain("See the figures (missing file) and the [supplier](https://example.test/supplier) in **bold**")
    expect(text).not.toContain("cannot be shown")
    expect(text).not.toContain("layout of the canvas")
  })

  it("says under the title what of the note the text does not show", async () => {
    const noteId = sharedNote()
    await store(noteId, (doc) => {
      write(doc, "Shown", ["Words.", "", "```canvas", "card a1: Apricots", "```"].join("\n"))
      blocks.addBlock(doc, "b1", "affine:bookmark", pageCard(doc), { "prop:url": "https://example.test/x" })
    })
    const { text } = await exported(editor, noteId)
    expect(text.startsWith("# Shown\n\nThe layout of the canvas is not drawn here.\n\nSome blocks cannot be shown here.\n\n")).toBe(true)
  })

  it("holds a picture added while it waited its turn", async () => {
    const noteId = await written(), bytes = png("late")
    const notes = w.h.context.humanNotes!
    const open = notes.open.bind(notes)
    const spy = vi.spyOn(notes, "open").mockImplementationOnce((id) => {
      const held = open(id)
      const read = held.read.bind(held)
      held.read = (async (...args: Parameters<typeof read>) => {
        const source = keep(noteId, bytes, "late.png")
        await store(noteId, (doc) => put(doc, "late", "image", pageCard(doc), { "prop:sourceId": source }))
        return read(...args)
      }) as typeof held.read
      return held
    })
    const { entries, text } = await exported(editor, noteId)
    spy.mockRestore()
    expect(entries.get("pictures/late.png")?.equals(bytes)).toBe(true)
    expect(text).not.toContain("Missing")
  })
})

describe("while it is being sent", () => {
  /** Asks for the zip, does `meanwhile` as the first piece arrives, and says whether the whole of it then did. */
  const arrivesWhole = (cookie: string, noteId: string, meanwhile: () => void): Promise<boolean> =>
    new Promise((resolve, reject) => {
      http.get(`${w.h.baseUrl}/api/human-notes/${noteId}/export`, { headers: { cookie } }, (reply) => {
        reply.once("data", meanwhile)
        reply.on("data", () => {})
        reply.on("error", () => {})
        reply.on("close", () => resolve(reply.complete))
      }).on("error", reject)
    })

  /** More than the connection holds on its way, so that most of it is still to be sent when the first piece arrives. */
  let noteId: string

  beforeAll(async () => {
    noteId = sharedNote()
    const sources = Array.from({ length: 8 }, (_, at) => keep(noteId, png(String(at).repeat(4 * 1024 * 1024)), `big-${at}.png`))
    await store(noteId, (doc) => {
      write(doc, "Heavy", "Words.")
      sources.forEach((source, at) => put(doc, `p${at}`, "image", pageCard(doc), { "prop:sourceId": source }))
    })
  }, 60_000)

  it("arrives whole for one who may read throughout", async () => {
    expect(await arrivesWhole(reader, noteId, () => {})).toBe(true)
  })

  it("goes on only while the note is shared with the asker", async () => {
    const person = slotOf("rae@example.test")
    const unshare = (): void => void w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(noteId, person)
    expect(await arrivesWhole(reader, noteId, unshare)).toBe(false)
  })

  it("goes on only while the note is not deleted", async () => {
    const remove = (): void => void w.h.db.prepare("UPDATE human_notes SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), noteId)
    expect(await arrivesWhole(editor, noteId, remove)).toBe(false)
  })
})

describe("a link that shows another note's title", () => {
  const named = (title: string, opts: NoteOpts = {}): string => {
    const id = world.makeNote(w.h, opts)
    w.h.db.prepare("UPDATE human_notes SET title = ? WHERE id = ?").run(title, id)
    return id
  }
  const chip = (id: string, block = ""): string => `[](/notes/people/${id}${block} "note")`

  /** A note both members may read, with a link to `there` in a line, in a table's cell and in a card. */
  async function linking(there: string): Promise<string> {
    const noteId = sharedNote()
    await store(noteId, (doc) => write(doc, "Index", [
      `See ${chip(there, "#b1")} first`, "",
      "| Where |", "| --- |", `| ${chip(there)} |`, "",
      "```canvas", `card a: Also ${chip(there)}`, "```",
    ].join("\n")))
    return noteId
  }

  const links = async (cookie: string, noteId: string): Promise<string[]> => {
    const { text } = await exported(cookie, noteId)
    const { noteLinks } = await import("../markdown/note-links.js")
    expect(text).not.toContain("[](")
    return noteLinks(text).map((link) => `${link.words} -> ${link.address}`)
  }
  const three = (words: string, there: string): string[] =>
    [`#b1`, "", ""].map((block) => `${words} -> /notes/people/${there}${block}`)

  it("says the title to its owner and to a member who may open that note, and stores it nowhere", async () => {
    const there = named("Launch plan", { read: [slotOf("rae@example.test")] })
    const noteId = await linking(there)

    expect(await links(w.op.cookie, noteId)).toEqual(three("Launch plan", there))
    expect(await links(reader, noteId)).toEqual(three("Launch plan", there))
    const row = w.h.db.prepare("SELECT f.body FROM human_notes n JOIN human_notes_fts f ON f.rowid = n.num WHERE n.id = ?").pluck().get(noteId)
    expect(row).not.toContain("Launch plan")
  })

  it("says only that it is private to somebody who may not open that note", async () => {
    const there = named("Salaries")
    const noteId = await linking(there)

    expect(await links(reader, noteId)).toEqual(three("Private note", there))
    expect((await exported(reader, noteId)).text).not.toContain("Salaries")
    expect(await links(w.op.cookie, noteId)).toEqual(three("Salaries", there))
  })

  it("says a deleted note's as its owner's screen does, and nothing of it to anybody else", async () => {
    const there = named("Old plan", { deleted: true, read: [slotOf("rae@example.test")] })
    const noteId = await linking(there)

    expect(await links(w.op.cookie, noteId)).toEqual(three("Old plan · deleted", there))
    expect(await links(reader, noteId)).toEqual(three("Private note", there))
  })

  it("keeps a title with characters Markdown uses as it is", async () => {
    const title = "Costs $5 *now* [draft] a|b <i> `x` \\ &amp; _y_ ~~z~~"
    const there = named(title)
    const noteId = await linking(there)
    const { fromMarkdown } = await import("mdast-util-from-markdown")
    const { gfm } = await import("micromark-extension-gfm")
    const { gfmFromMarkdown } = await import("mdast-util-gfm")
    const { text } = await exported(w.op.cookie, noteId)

    const found: string[] = []
    const walk = (node: any): void => {
      if (node.type === "link") found.push(node.children.map((child: any) => child.value ?? "?").join(""))
      for (const child of node.children ?? []) walk(child)
    }
    walk(fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }))

    // The card's is inside a code block, where nothing is a link.
    expect(found).toEqual([title, title])
  })
})

describe("who may not have it", () => {
  const missing = "n999999999999999"
  const answer = async (reply: Response): Promise<unknown> =>
    [reply.status, await reply.text(), reply.headers.get("content-type"), reply.headers.get("content-disposition")]

  const chat = async (): Promise<Record<string, string>> => {
    const { createSession } = await import("../../../sessions/registry.js")
    const id = createSession({ engine: "claude", source: "web", sourceRef: "web:export", employee: "alice", people: ["@operator"], noteBehind: ["@operator"] } as never).id
    return {
      authorization: "Bearer unused", [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
    }
  }

  it("answers everybody else as it answers for a note that is not there, to the byte", async () => {
    const noteId = await written({ open: true })
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js")
    const askers: Array<[string, string | undefined, Record<string, string>]> = [
      ["another owner", w.eve.cookie, {}],
      ["a member the note is not shared with", stranger, {}],
      ["the gateway's own token", undefined, { authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the owner's browser with the gateway's token", w.op.cookie, { authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the operator's own chat", undefined, { ...(await chat()), authorization: `Bearer ${GATEWAY_TOKEN}` }],
      ["the owner's browser saying it is a chat", w.op.cookie, { [identity.CALLER_SESSION_HEADER]: "x" }],
      ["a page of another origin with the owner's cookie", w.op.cookie, { "sec-fetch-site": "same-site" }],
      ["nobody signed in", undefined, {}],
    ]
    for (const [who, cookie, headers] of askers) {
      const real = await ask(cookie, noteId, headers)
      expect(real.status, who).toBeGreaterThanOrEqual(400)
      expect(await answer(real), who).toEqual(await answer(await ask(cookie, missing, headers)))
    }
  })

  it("is had by a board member through the members' own router, for a note shared with them and no other", async () => {
    // Theirs is closed to whatever it does not list, and says so: so this is the router that answers them.
    expect((await fetch(`${w.h.baseUrl}/api/notes`, { headers: { cookie: reader } })).status).toBe(403)
    const shared = await written(), other = await written({ edit: [], read: [] })
    expect((await ask(reader, shared)).status).toBe(200)
    expect(await answer(await ask(reader, other))).toEqual(await answer(await ask(reader, missing)))
  })

  it("is gone with the share", async () => {
    const noteId = await written()
    expect((await ask(reader, noteId)).status).toBe(200)
    w.h.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(noteId, slotOf("rae@example.test"))
    expect(await answer(await ask(reader, noteId))).toEqual(await answer(await ask(reader, missing)))
  })

  it("tells a deleted note's owner to restore it, and anybody else nothing", async () => {
    const noteId = await written({ deleted: true })
    for (const cookie of [reader, editor, stranger, w.eve.cookie]) {
      expect(await answer(await ask(cookie, noteId))).toEqual(await answer(await ask(cookie, missing)))
    }
    const owner = await ask(w.op.cookie, noteId)
    expect(owner.status).toBe(409)
    expect(await owner.json()).toEqual({ error: "This note is deleted. Restore it first." })
  })

  it("is not there while Notes is off", async () => {
    const noteId = await written()
    const config = w.h.context.config as { gateway: { notesEnabled?: boolean } }
    config.gateway.notesEnabled = false
    try {
      expect((await ask(editor, noteId)).status).toBe(404)
    } finally {
      delete config.gateway.notesEnabled
    }
  })
})
