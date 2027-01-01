import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import WebSocket from "ws"
import * as Y from "yjs"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NOTE_CLOSE, NOTE_FRAME, NOTE_MAX_UPDATE_BYTES, noteFrame } from "@hundredfold/gateway-events"
import type { StartHelper } from "../helper-host.js"
import type { LiveNotes } from "../live-types.js"
import type { Faults } from "./in-process.js"
import { stepOne, updateOf, type Page } from "./socket-client.js"
import type { SocketWorld } from "./socket-world.js"

/**
 * T022 (specs/025-notes-canvas, FR-019, SC-010): a note's live connection on a real gateway, with the notes helper run
 * in the test's process.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-socket-"))

const helper = vi.hoisted(() => ({ start: undefined as undefined | StartHelper }))
/** The live notes the gateway makes for itself, for a test to save in as an agent will. */
const gateway = vi.hoisted(() => ({ notes: undefined as undefined | LiveNotes }))
vi.mock("../live.js", async (original) => {
  const live = await original<typeof import("../live.js")>()
  return { ...live, createLiveNotes: (...made: Parameters<typeof live.createLiveNotes>) => (gateway.notes = live.createLiveNotes(...made)) }
})
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}))

/** What the helper is made to do, for the tests that need it to. */
const faults: Faults = {}
let w: SocketWorld
let blocks: typeof import("./live-world.js")

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess({
    dies: (message) => faults.dies?.(message), takes: (message) => faults.takes?.(message),
  })
  blocks = await import("./live-world.js")
  w = await (await import("./socket-world.js")).startSocketWorld()
}, 120_000)

afterAll(async () => { await w?.stopGateway() }, 60_000)

afterEach(() => {
  faults.dies = undefined
  faults.takes = undefined
  w.closePages()
})

/** The first block of the page that words are typed in. */
function paragraph(doc: Y.Doc): Y.Text {
  const block = [...blocks.blocks(doc).values()].find((one) => one.get("sys:flavour") === "affine:paragraph")!
  return block.get("prop:text") as Y.Text
}

const type = (page: Page, words: string): void => page.type((doc) => paragraph(doc).insert(paragraph(doc).length, words))

const wordsIn = (page: Page): string => paragraph(page.doc).toString()

/** What the database has of the note's words, as search reads them. */
const stored = (noteId: string): string => (w.db.prepare(
  "SELECT f.body FROM human_notes n JOIN human_notes_fts f ON f.rowid = n.num WHERE n.id = ?").pluck().get(noteId) as string) ?? ""

/** What the read route draws, which is the document and not the index. */
const drawn = async (noteId: string): Promise<string> =>
  (await w.request(w.op, "GET", `/api/human-notes/${noteId}`)).body.markdown

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe("opening a note", () => {
  it("says hello, who is here and what it has, and gives the page the document", async () => {
    const note = await w.make(w.op, "Release plan")
    const page = await w.open(w.op, note)
    expect(page.heard.map((one) => one.type)).toEqual(["hello", "here", "sync:0", "sync:1"])
    expect(page.notices("hello")[0]).toEqual({ type: "hello", version: 1, document: 0, you: w.op.slot, edit: true })
    expect(page.notices("here")[0]!.people).toEqual([{ who: { id: w.op.slot, name: "olive", kind: "person" } }])
    expect(blocks.blocks(page.doc).size).toBeGreaterThan(2)
  })

  it("keeps two pages of two people in step, says what is saved, and sends nobody their own typing", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const mine = await w.open(w.op, note)
    const theirs = await w.open(w.mo, note)
    await mine.until(() => mine.notices("here").at(-1)!.people.length === 2)
    const before = mine.heard.filter((one) => one.type === "sync:2").length

    type(mine, "Ship on Friday. ")
    await mine.saved(1)
    expect(await drawn(note)).toContain("Ship on Friday.")
    await theirs.until(() => wordsIn(theirs).includes("Ship on Friday."))
    expect(mine.heard.filter((one) => one.type === "sync:2")).toHaveLength(before)

    type(theirs, "Agreed.")
    await theirs.saved(1)
    await mine.until(() => wordsIn(mine) === "Ship on Friday. Agreed.")
    await expect.poll(() => stored(note), { timeout: 10_000 }).toContain("Agreed.")

    theirs.close()
    await mine.until(() => mine.notices("here").at(-1)!.people.length === 1)
  })

  it("counts every frame that carries an update, one that changes nothing included", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    page.send(updateOf(Y.encodeStateAsUpdate(page.doc)))
    await page.saved(1)
    type(page, "a")
    type(page, "b")
    await page.saved(3)
    expect(wordsIn(await w.open(w.op, note))).toBe("ab")
  })

  it("holds back what follows an update that waits, until what it needs arrives", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    const made: Uint8Array[] = []
    page.doc.on("update", (update: Uint8Array) => void made.push(update))
    paragraph(page.doc).insert(0, "first ")
    paragraph(page.doc).insert(6, "second")
    // The second builds on the first, which has not been sent.
    page.send(noteFrame(NOTE_FRAME.update, made[1]!))
    page.send(updateOf(Y.encodeStateAsUpdate(page.doc, Y.encodeStateVector(page.doc))))
    await pause(600)
    expect(page.notices("saved")).toEqual([])
    page.send(noteFrame(NOTE_FRAME.update, made[0]!))
    await page.saved(3)
    expect(wordsIn(await w.open(w.op, note))).toBe("first second")
  })

  it("sends hello and then closes a page that speaks another version or holds another document", async () => {
    const note = await w.make(w.op)
    for (const query of ["version=2", "", "version=1&document=3"]) {
      const page = w.page(w.op, note, query)
      expect(await page.closed).toBe(NOTE_CLOSE.newer)
      expect(page.heard.map((one) => one.type)).toEqual(["hello"])
    }
  })
})

describe("who may not have it", () => {
  /** Nothing of a note, and the same answer as for one that is not there. */
  async function refusedWith(who: Parameters<SocketWorld["page"]>[0], noteId: string, code: number): Promise<void> {
    for (const id of [noteId, "nosuchnote000000"]) {
      const page = w.page(who, id)
      expect(await page.closed, id).toBe(code)
      expect(page.heard, id).toEqual([])
    }
  }

  it("closes somebody else, a chat, the gateway's token and a browser that is signed out", async () => {
    const note = await w.make(w.op, "Private plan")
    await refusedWith(w.mo, note, NOTE_CLOSE.denied)
    await refusedWith(w.eve, note, NOTE_CLOSE.denied)
    await refusedWith({ authorization: `Bearer ${w.token}` }, note, NOTE_CLOSE.denied)
    await refusedWith({ authorization: `Bearer ${w.token}`, cookie: w.op.cookie }, note, NOTE_CLOSE.denied)
    await refusedWith({}, note, NOTE_CLOSE.signedOut)
    await refusedWith({ cookie: "nonsense=1" }, note, NOTE_CLOSE.signedOut)
  })

  it("refuses the upgrade of a page of another origin, before anything is asked", async () => {
    const note = await w.make(w.op)
    for (const who of [w.op, w.mo]) {
      const socket = new WebSocket(w.url(note), { headers: { cookie: who.cookie }, origin: "https://elsewhere.example" })
      const status = await new Promise<number | undefined>((resolve) => {
        socket.on("unexpected-response", (_req, res) => resolve(res.statusCode))
        socket.on("open", () => resolve(undefined))
      })
      expect(status).toBe(403)
    }
  })

  it("closes a page within 5 seconds of access being taken away, however it was taken, and sends it nothing after", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const mine = await w.open(w.op, note)
    const theirs = await w.open(w.mo, note)
    const taken = Date.now()
    // Nothing is told: the row just goes.
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(note)
    type(mine, "after-access-went")
    expect(await theirs.closed).toBe(NOTE_CLOSE.denied)
    expect(Date.now() - taken).toBeLessThan(5_000)
    expect(theirs.bytes()).not.toContain("after-access-went")
    await mine.until(() => mine.notices("here").at(-1)!.people.length === 1)
  }, 20_000)

  it("closes a deleted note's pages at once, the owner's as one they can restore", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const mine = await w.open(w.op, note)
    const theirs = await w.open(w.mo, note)
    const asked = Date.now()
    expect((await w.request(w.op, "DELETE", `/api/human-notes/${note}`)).status).toBe(200)
    expect(await mine.closed).toBe(NOTE_CLOSE.deleted)
    expect(await theirs.closed).toBe(NOTE_CLOSE.denied)
    expect(Date.now() - asked).toBeLessThan(2_000)
    // And one that comes back afterwards is told the same.
    expect(await w.page(w.op, note).closed).toBe(NOTE_CLOSE.deleted)
  })

  it("tells a page whose right to edit changes, and takes nothing more from one that may only read", async () => {
    const note = await w.make(w.op)
    w.share(note, w.eve, "edit")
    const page = await w.open(w.eve, note)
    w.share(note, w.eve, "read")
    await page.until(() => page.notices("access").length === 1)
    expect(page.notices("access")[0]).toEqual({ type: "access", edit: false })
    type(page, "not-taken")
    expect(await page.closed).toBe(NOTE_CLOSE.refused)
    expect(page.notices("refused")).toEqual([{ type: "refused", why: "read-only" }])
    expect(await drawn(note)).not.toContain("not-taken")

    const viewer = await w.open(w.eve, note)
    expect(viewer.notices("hello")[0]!.edit).toBe(false)
    w.share(note, w.eve, "edit")
    await viewer.until(() => viewer.notices("access").length === 1)
    expect(viewer.notices("access")[0]!.edit).toBe(true)
  }, 20_000)

  it("closes a member's page when their account is disabled", async () => {
    const note = await w.make(w.mo)
    const page = await w.open(w.mo, note)
    expect((await w.request(w.op, "PATCH", `/api/people/${w.mo.id}`, { status: "disabled" })).status).toBe(200)
    expect(await page.closed).toBe(NOTE_CLOSE.signedOut)
    expect(await w.page(w.mo, note).closed).toBe(NOTE_CLOSE.signedOut)
    await w.request(w.op, "PATCH", `/api/people/${w.mo.id}`, { status: "active" })
    const login = await fetch(`${w.base}/api/auth/login`, {
      method: "POST", headers: { origin: w.base, "content-type": "application/json" },
      body: JSON.stringify({ email: "mo@example.test", password: "correct horse battery staple" }),
    })
    w.mo.cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
  })

  it("sends nobody words that were removed before they had access", async () => {
    const note = await w.make(w.op)
    const mine = await w.open(w.op, note)
    type(mine, "kept removed-before-you-came")
    mine.type((doc) => paragraph(doc).delete(4, 24))
    await mine.saved(2)
    w.share(note, w.mo, "read")
    const theirs = await w.open(w.mo, note)
    expect(wordsIn(theirs)).toBe("kept")
    expect(theirs.bytes()).not.toContain("removed-before-you-came")
  })
})

describe("an update that is not taken", () => {
  /** Closes with the code, and has said first what was accepted before it. */
  async function closedAfterSaved(send: (page: Page) => void, code: number, why?: "large"): Promise<void> {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    type(page, "accepted first. ")
    send(page)
    expect(await page.closed).toBe(code)
    expect(page.notices("saved").at(-1)?.upTo).toBe(1)
    expect(page.notices("refused")).toEqual(why ? [{ type: "refused", why }] : [])
    expect(await drawn(note)).toContain("accepted first.")
  }

  it("is too large", async () => {
    await closedAfterSaved((page) => type(page, "x".repeat(NOTE_MAX_UPDATE_BYTES)), NOTE_CLOSE.refused, "large")
  }, 60_000)

  it("is no update, no whole message or no frame", async () => {
    const bad = [
      noteFrame(NOTE_FRAME.update, Uint8Array.of(9, 9, 9, 9)),
      // A length that says more than was sent.
      noteFrame(NOTE_FRAME.sync, Uint8Array.of(2, 200, 1, 7)),
      noteFrame(NOTE_FRAME.sync, Uint8Array.of(9)),
      noteFrame(NOTE_FRAME.notice, Uint8Array.of(1)),
      Uint8Array.of(77),
    ]
    for (const frame of bad) await closedAfterSaved((page) => page.send(frame), NOTE_CLOSE.refused)
  }, 60_000)

  it("meets a helper that dies, and the page is to send it again", async () => {
    await closedAfterSaved((page) => {
      faults.dies = (message) => (message.kind === "apply" && message.update.length > 60 ? { how: "memory" } : undefined)
      type(page, "lost-with-the-helper ".repeat(5))
    }, 1013)
  })

  it("is past the time its person has in a minute, and no other person's notes stop", async () => {
    const mine = await w.make(w.eve)
    const other = await w.make(w.op)
    const page = await w.open(w.eve, mine)
    const bystander = await w.open(w.op, other)
    faults.takes = (message) => (message.kind === "apply" && message.note === mine ? 11_000 : undefined)
    type(page, "costly")
    expect(await page.closed).toBe(NOTE_CLOSE.spent)
    type(bystander, "still-typing")
    await bystander.saved(1)
    expect(await w.page(w.eve, mine).closed).toBe(NOTE_CLOSE.spent)
  })
})

describe("who is here, and the limits", () => {
  it("shows an agent that has just saved, for 6 seconds, by the gateway's own knowledge", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    const { writing } = await import("./in-process.js")
    const held = gateway.notes!.open(note)
    const add = writing((doc: Y.Doc) => ({ result: paragraph(doc).insert(0, "from the agent") }))
    const saved = Date.now()
    await held.write({ agent: "alice", sessionId: "session-1" }, add, () => true)
    held.release()
    await page.until(() => wordsIn(page) === "from the agent")
    const agent = { who: { id: "agent:alice", name: "alice", kind: "agent" } }
    await page.until(() => page.notices("here").at(-1)!.people.length === 2)
    expect(page.notices("here").at(-1)!.people).toContainEqual(agent)
    await page.until(() => page.notices("here").at(-1)!.people.length === 1, 8_000)
    expect(Date.now() - saved).toBeGreaterThanOrEqual(6_000)
  }, 20_000)

  it("lets one person have only so many pages", async () => {
    const note = await w.make(w.op)
    const pages = Array.from({ length: 32 }, () => w.page(w.op, note))
    await Promise.all(pages.map((page) => page.asked))
    const over = w.page(w.op, note)
    expect(await over.closed).toBe(NOTE_CLOSE.spent)
    expect(over.heard).toEqual([])
    // Another person is not held to this one's count.
    w.share(note, w.mo, "read")
    await w.open(w.mo, note)
    pages[0]!.close()
    await pages[0]!.closed
    await pause(100)
    await w.open(w.op, note)
  }, 30_000)

  it("lets go of a page that does not read what it is sent", async () => {
    const note = await w.make(w.op)
    const slow = await w.open(w.op, note)
    slow.socket.pause()
    // Asked again and again, the answers pile up on the gateway's side.
    const filler = await w.open(w.op, note)
    type(filler, "y".repeat(1_500_000))
    await filler.saved(1)
    for (let asked = 0; asked < 60; asked++) slow.send(stepOne(new Y.Doc()))
    const gone = new Promise<void>((resolve) => slow.socket.on("close", () => resolve()))
    await pause(3_000)
    slow.socket.resume()
    await gone
    // Dropped, not closed with a reason: a close would have queued behind all that was unread.
    expect(slow.code()).toBe(1006)
    // The others go on.
    type(filler, "z")
    await filler.saved(2)
  }, 60_000)

  it("says what is saved, then closes, when the gateway stops", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    type(page, "just-before-the-stop")
    // Read by the gateway, and not yet on the disk.
    await page.until(() => page.socket.bufferedAmount === 0)
    await pause(20)
    await w.stopGateway()
    expect(await page.closed).toBe(1012)
    expect(page.notices("saved").at(-1)?.upTo).toBe(1)
    expect(stored(note)).toContain("just-before-the-stop")
  }, 30_000)
})
