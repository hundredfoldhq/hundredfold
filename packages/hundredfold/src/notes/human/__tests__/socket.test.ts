import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import WebSocket from "ws"
import * as Y from "yjs"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { NOTE_CLOSE, NOTE_FRAME, NOTE_MAX_UPDATE_BYTES, noteFrame } from "@hundredfold/gateway-events"
import { sweepHeartbeat, type HeartbeatSocket } from "../../../gateway/ws-heartbeat.js"
import type { StartHelper } from "../helper-host.js"
import { GUARD } from "../live-guard.js"
import type { LiveNotes } from "../live-types.js"
import type { Faults } from "./in-process.js"
import type { NoteSockets } from "../socket.js"
import { MAX_UNSENT_BYTES } from "../socket-load.js"
import { stepOne, updateOf, type Page } from "./socket-client.js"
import { answerFrame } from "../socket-frames.js"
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
/** The gateway's own ends of the live connections. */
const serverSide = vi.hoisted(() => ({ wss: undefined as undefined | NoteSockets["wss"] }))
vi.mock("../socket.js", async (original) => {
  const socket = await original<typeof import("../socket.js")>()
  return {
    ...socket,
    createNoteSockets: (...made: Parameters<typeof socket.createNoteSockets>) => {
      const sockets = socket.createNoteSockets(...made)
      serverSide.wss = sockets.wss
      return sockets
    },
  }
})
vi.mock("../helper-host.js", async (original) => ({
  ...(await original<typeof import("../helper-host.js")>()),
  forkHelper: (): StartHelper => () => helper.start!(),
}))

/** Where a test has it, whoever is at a page has become somebody else. */
const became = vi.hoisted(() => ({ writer: undefined as undefined | string }))
vi.mock("../socket-standing.js", async (original) => {
  const standing = await original<typeof import("../socket-standing.js")>()
  return {
    ...standing,
    standingOf: (...asked: Parameters<typeof standing.standingOf>) => {
      const now = standing.standingOf(...asked)
      return became.writer === undefined || "close" in now ? now : { ...now, writer: became.writer }
    },
  }
})

/** No sweeps but a test's own, so that one cannot fall between two of them. */
vi.mock("../../../gateway/ws-heartbeat.js", async (original) => ({
  ...(await original<typeof import("../../../gateway/ws-heartbeat.js")>()),
  startWsHeartbeat: () => () => {},
}))

/**
 * One person makes nearly all the notes here, and on a busy host every helper call is slow: only the test of the time
 * budget holds anybody to it.
 */
const BUDGET_MS = GUARD.budgetMs
GUARD.budgetMs = GUARD.longBudgetMs = Infinity

/** What the helper is made to do, for the tests that need it to. */
const faults: Faults = {}
let w: SocketWorld
let blocks: typeof import("./live-world.js")

beforeAll(async () => {
  helper.start = (await import("./in-process.js")).inProcess({
    dies: (message) => faults.dies?.(message), takes: (message) => faults.takes?.(message),
    lasts: (message) => faults.lasts?.(message),
  })
  blocks = await import("./live-world.js")
  w = await (await import("./socket-world.js")).startSocketWorld()
}, 120_000)

afterAll(async () => { await w?.stopGateway() }, 60_000)

afterEach(() => {
  faults.dies = undefined
  faults.takes = undefined
  faults.lasts = undefined
  became.writer = undefined
  GUARD.budgetMs = Infinity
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

  it("gives the note's document number, and lets in a page that has none yet or that one", async () => {
    const note = await w.make(w.op)
    // As a version restored over a note that could not be opened leaves it.
    w.db.prepare("UPDATE human_notes SET doc_number = 3 WHERE id = ?").run(note)
    for (const query of ["version=1", "version=1&document=3"]) {
      const page = w.page(w.op, note, query)
      await page.load()
      expect(page.notices("hello")[0]!.document).toBe(3)
    }
    expect(await w.page(w.op, note, "version=1&document=0").closed).toBe(NOTE_CLOSE.newer)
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

async function signIn(who: SocketWorld["op"], email: string): Promise<void> {
  const login = await fetch(`${w.base}/api/auth/login`, {
    method: "POST", headers: { origin: w.base, "content-type": "application/json" },
    body: JSON.stringify({ email, password: "correct horse battery staple" }),
  })
  who.cookie = login.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ")
}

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

  it("does not take up among the pages a connection it will not let in", async () => {
    const note = await w.make(w.op)
    const before = new Set(serverSide.wss!.clients)
    const nobody = w.page({}, note)
    expect(await nobody.closed).toBe(NOTE_CLOSE.signedOut)
    const chat = w.page({ authorization: `Bearer ${w.token}` }, note)
    expect(await chat.closed).toBe(NOTE_CLOSE.denied)
    expect([...serverSide.wss!.clients].filter((one) => !before.has(one))).toEqual([])
  })

  it("is not a member's app where their cookie comes with what only an agent or the gateway sends", async () => {
    const note = await w.make(w.mo)
    const alsoSent: Record<string, string>[] = [{ authorization: `Bearer ${w.token}` }, { "x-hundredfold-session-id": "session-1" }]
    for (const extra of alsoSent) {
      expect(await w.page({ cookie: w.mo.cookie, ...extra }, note).closed).toBe(NOTE_CLOSE.denied)
    }
    await w.open(w.mo, note)
  })

  it("closes a member's page once their sign-in has gone unused past its limit", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const page = await w.open(w.mo, note)
    const seen = (at: Date) => w.db.prepare("UPDATE user_sessions SET last_seen_at = ? WHERE user_id = ?")
      .run(at.toISOString(), w.mo.id)
    seen(new Date(Date.now() - 31 * 86_400_000))
    try {
      expect(await page.closed).toBe(NOTE_CLOSE.signedOut)
      expect(await w.page(w.mo, note).closed).toBe(NOTE_CLOSE.signedOut)
    } finally {
      seen(new Date())
    }
  }, 30_000)

  it("closes a page that is somebody else's by now, to begin again, and takes nothing more under the old name", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    became.writer = "user:somebody-else"
    type(page, "typed-as-another")
    expect(await page.closed).toBe(1001)
    expect(await drawn(note)).not.toContain("typed-as-another")
    became.writer = undefined
    await w.open(w.op, note)
  })

  it("closes a page whose document has been replaced, and takes nothing of the old one", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    w.db.prepare("UPDATE human_notes SET doc_number = doc_number + 1 WHERE id = ?").run(note)
    type(page, "from-the-old-document")
    expect(await page.closed).toBe(NOTE_CLOSE.newer)
    expect(await drawn(note)).not.toContain("from-the-old-document")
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

  it("closes a page that was already closing as soon as its person may not have the note, and says that", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const theirs = await w.open(w.mo, note)
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || !slow) return undefined
      slow = false
      return 13_000
    }
    type(theirs, "still-being-applied")
    // A frame of no known kind: the page is closing from here, and waits for what is being applied.
    theirs.send(new Uint8Array([99]))
    await pause(200)
    expect(theirs.code()).toBeUndefined()
    const taken = Date.now()
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(note)
    expect(await theirs.closed).toBe(NOTE_CLOSE.denied)
    expect(Date.now() - taken).toBeLessThan(5_000)
  }, 30_000)

  it("tells and closes open pages at once where access is changed or taken back by the routes that share", async () => {
    const note = await w.make(w.op)
    const share = (method: "PUT" | "DELETE", role?: "read" | "edit") =>
      w.request(w.op, method, `/api/human-notes/${note}/people/${w.mo.id}`, role && { role })
    expect((await share("PUT", "edit")).status).toBe(200)
    const page = await w.open(w.mo, note)
    // Well within what is left to the asking done every few seconds.
    const changed = Date.now()
    expect((await share("PUT", "read")).status).toBe(200)
    await page.until(() => page.notices("access").length === 1)
    expect(page.notices("access")).toEqual([{ type: "access", edit: false }])
    expect((await share("DELETE")).status).toBe(200)
    expect(await page.closed).toBe(NOTE_CLOSE.denied)
    expect(Date.now() - changed).toBeLessThan(2_000)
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
    await signIn(w.mo, "mo@example.test")
  })

  it("closes the page of whoever signs out, a member's and the operator's", async () => {
    for (const [who, email] of [[w.mo, "mo@example.test"], [w.op, "olive@example.test"]] as const) {
      const note = await w.make(who)
      const page = await w.open(who, note)
      const asked = Date.now()
      expect((await w.request(who, "POST", "/api/auth/logout")).status).toBe(200)
      expect(await page.closed, email).toBe(NOTE_CLOSE.signedOut)
      expect(Date.now() - asked).toBeLessThan(5_000)
      await signIn(who, email)
    }
  }, 30_000)

  it("lets a new reader in through the history's cut, sends them nothing from before it, and closes them at once", async () => {
    const note = await w.make(w.op)
    const mine = await w.open(w.op, note)
    type(mine, "kept removed-before-you-came")
    mine.type((doc) => paragraph(doc).delete(4, 24))
    // A link given again: nothing shows the first address, and the document keeps it until it is tidied.
    mine.type((doc) => paragraph(doc).format(0, 4, { link: "https://gone.example/removed-link-address" }))
    mine.type((doc) => paragraph(doc).format(0, 4, { link: "https://kept.example/" }))
    await mine.saved(4)
    const held = gateway.notes!.open(note)
    const cut = await held.cut({ person: w.op.slot }, (since) => {
      w.db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, ?, 'read', ?)").run(note, w.mo.slot, since)
    })
    held.release()
    expect(cut).toEqual({ since: expect.any(String) })

    const theirs = await w.open(w.mo, note)
    expect(wordsIn(theirs)).toBe("kept")
    expect(theirs.bytes()).not.toContain("removed-before-you-came")
    expect(theirs.bytes()).not.toContain("removed-link-address")

    const { tellNoteChanged } = await import("../events.js")
    const taken = Date.now()
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(note)
    tellNoteChanged(() => {}, note, "updated")
    expect(await theirs.closed).toBe(NOTE_CLOSE.denied)
    expect(Date.now() - taken).toBeLessThan(1_000)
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

  it("meets a helper that is stopped from outside, and the page is to send it again", async () => {
    await closedAfterSaved((page) => {
      faults.dies = (message) => (message.kind === "apply" && message.update.length > 60 ? { how: "killed" } : undefined)
      type(page, "lost-with-the-helper ".repeat(5))
    }, 1013)
  })

  it("ends the helper by itself: refused for good, so that it counts once and its typist goes on", async () => {
    const note = await w.make(w.mo)
    const page = await w.open(w.mo, note)
    faults.dies = (message) => (message.kind === "apply" && message.update.length > 60 ? { how: "cpu" } : undefined)
    type(page, "a paste that takes too long ".repeat(5))
    // Told so, the page keeps the words and does not send them again by itself, as it would after being stopped.
    expect(await page.closed).toBe(NOTE_CLOSE.refused)
    expect(page.notices("refused")).toEqual([{ type: "refused", why: "large" }])
    // Counted once, they are not held back: their next page changes the note as before.
    const next = await w.open(w.mo, note)
    type(next, "short")
    await next.saved(1)
    const { markdown } = (await w.request(w.mo, "GET", `/api/human-notes/${note}`)).body
    expect(markdown).toContain("short")
    expect(markdown).not.toContain("too long")
  })

  it("is past the time its person has in a minute, and no other person's notes stop", async () => {
    const mine = await w.make(w.eve)
    // Somebody who has made few notes: what earlier tests spent does not count against them.
    const other = await w.make(w.mo)
    const page = await w.open(w.eve, mine)
    const bystander = await w.open(w.mo, other)
    GUARD.budgetMs = BUDGET_MS
    faults.takes = (message) => (message.kind === "apply" && message.note === mine ? GUARD.budgetMs + 1_000 : undefined)
    type(page, "costly")
    expect(await page.closed).toBe(NOTE_CLOSE.spent)
    type(bystander, "still-typing")
    await bystander.saved(1)
    expect(await w.page(w.eve, mine).closed).toBe(NOTE_CLOSE.spent)
  })
})

describe("words that arrive for a place somebody removed", () => {
  /** A page that has typed into a paragraph another has removed since, and has not heard of it. */
  async function late(words: string, typist = w.op): Promise<{ page: Page; typed: Uint8Array; note: string }> {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const mine = await w.open(typist, note)
    const theirs = await w.open(typist === w.op ? w.mo : w.op, note)
    const made: Uint8Array[] = []
    const keep = (update: Uint8Array): void => void made.push(update)
    mine.doc.on("update", keep)
    paragraph(mine.doc).insert(0, words)
    mine.doc.off("update", keep)
    theirs.type((doc) => {
      const [id] = [...blocks.blocks(doc)].find(([, block]) => block.get("sys:flavour") === "affine:paragraph")!
      for (const block of blocks.blocks(doc).values()) {
        const list = block.get("sys:children") as Y.Array<string>
        const at = list.toArray().indexOf(id)
        if (at >= 0) list.delete(at, 1)
      }
      blocks.blocks(doc).delete(id)
    })
    await theirs.saved(1)
    return { page: mine, typed: noteFrame(NOTE_FRAME.update, made[0]!), note }
  }

  const order = (page: Page): string[] => page.heard.map((one) => one.type).filter((type) => type === "unplaced" || type === "saved")

  const waiting = (noteId: string): string[] =>
    w.db.prepare("SELECT id FROM human_note_unplaced WHERE note_id = ?").pluck().all(noteId) as string[]

  it("are told to whoever typed them, and stored, before that update is said to be saved", async () => {
    const { page, typed, note } = await late("nowhere-to-go")
    /** What the database held of them as `saved` arrived. */
    let kept: string[] | undefined
    page.socket.on("message", () => { if (page.notices("saved").length) kept ??= waiting(note) })
    page.send(typed)
    await page.saved(1)
    expect(order(page)).toEqual(["unplaced", "saved"])
    const id = page.notices("unplaced")[0]!.items[0]!.id
    expect(page.notices("unplaced")[0]!.items).toEqual([{ id, block: expect.any(String), text: "nowhere-to-go" }])
    expect(kept).toEqual([id])
  })

  it("are taken back from their typist's open page once they are in the note after all, and from no other", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const mine = await w.open(w.op, note)
    const theirs = await w.open(w.mo, note)
    await Promise.all([mine.load(), theirs.load()])
    // As it was before they typed, which is what the removal is made on.
    const before = new Y.Doc()
    Y.applyUpdate(before, Y.encodeStateAsUpdate(theirs.doc))
    type(mine, "back-again")
    await mine.saved(1)
    const made: Uint8Array[] = []
    before.on("update", (update: Uint8Array) => made.push(update))
    const [block] = [...blocks.blocks(before)].find(([, one]) => one.get("sys:flavour") === "affine:paragraph")!
    before.transact(() => {
      for (const one of blocks.blocks(before).values()) {
        const list = one.get("sys:children") as Y.Array<string>
        const at = list.toArray().indexOf(block)
        if (at >= 0) list.delete(at, 1)
      }
      blocks.blocks(before).delete(block)
    })
    theirs.send(noteFrame(NOTE_FRAME.update, made[0]!))
    await mine.until(() => mine.notices("unplaced").length > 0)
    const id = mine.notices("unplaced")[0]!.items[0]!.id
    const { changes } = (await w.request(w.op, "GET", `/api/human-notes/${note}/changes`)).body as { changes: { id: string; by: string }[] }
    const removal = changes.find((one) => one.by === "mo")!
    await w.request(w.op, "POST", `/api/human-notes/${note}/changes/${removal.id}/undo`)
    await mine.until(() => mine.notices("placed").length > 0)
    expect(mine.notices("placed")).toEqual([{ type: "placed", items: [{ id, text: "" }] }])
    expect(theirs.notices("placed")).toEqual([])
  })

  it("are not said to be in the note to a typist who may no longer have it", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "edit")
    const typist = await w.open(w.mo, note)
    const remover = await w.open(w.op, note)
    await Promise.all([typist.load(), remover.load()])
    const before = new Y.Doc()
    Y.applyUpdate(before, Y.encodeStateAsUpdate(remover.doc))
    type(typist, "back-again")
    await typist.saved(1)
    const made: Uint8Array[] = []
    before.on("update", (update: Uint8Array) => made.push(update))
    const [block] = [...blocks.blocks(before)].find(([, one]) => one.get("sys:flavour") === "affine:paragraph")!
    before.transact(() => {
      for (const one of blocks.blocks(before).values()) {
        const list = one.get("sys:children") as Y.Array<string>
        const at = list.toArray().indexOf(block)
        if (at >= 0) list.delete(at, 1)
      }
      blocks.blocks(before).delete(block)
    })
    remover.send(noteFrame(NOTE_FRAME.update, made[0]!))
    await typist.until(() => typist.notices("unplaced").length > 0)
    const { changes } = (await w.request(w.op, "GET", `/api/human-notes/${note}/changes`)).body as { changes: { id: string; by: string }[] }
    // The last of them: the note's making is its owner's too.
    const removal = changes.at(-1)!
    // The row just goes, and the page has not been found out yet when the words are back.
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(note)
    await w.request(w.op, "POST", `/api/human-notes/${note}/changes/${removal.id}/undo`)
    expect(await typist.closed).toBe(NOTE_CLOSE.denied)
    expect(typist.notices("placed")).toEqual([])
    expect(await drawn(note)).toContain("back-again")
  }, 20_000)

  it("count as what a page had on connecting until it has answered the gateway's sync", async () => {
    const { Note } = await import("../live-note.js")
    const applied = vi.spyOn(Note.prototype, "apply")
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    await page.load()
    type(page, "first")
    await page.saved(1)
    page.send(answerFrame(Y.encodeStateAsUpdate(page.doc)))
    await page.saved(2)
    type(page, "later")
    await page.saved(3)
    expect(applied.mock.calls.map(([, , how]) => how.returning)).toEqual([true, true, false])
    applied.mockRestore()
  })

  it("hand each typist their own letters and the block's id, and nothing else of the note", async () => {
    const note = await w.make(w.op, "TITLE-NOT-THEIRS")
    w.share(note, w.mo, "edit")
    const mine = await w.open(w.mo, note)
    const theirs = await w.open(w.op, note)
    const remover = await w.open(w.op, note)
    // As it was before either typed, which is what the removal is made on.
    const before = new Y.Doc()
    Y.applyUpdate(before, Y.encodeStateAsUpdate(remover.doc))
    // Letter by letter, each after the other's, so that their stretches are mixed in one text.
    for (const [page, letter] of [[mine, "m"], [theirs, "O"], [mine, "n"], [theirs, "P"]] as const) {
      type(page, letter)
      await page.until(() => wordsIn(page).endsWith(letter))
      await Promise.all([mine, theirs].map((other) => other.until(() => wordsIn(other).endsWith(letter))))
    }
    expect(wordsIn(mine)).toBe("mOnP")
    const made: Uint8Array[] = []
    before.on("update", (update: Uint8Array) => made.push(update))
    const [id] = [...blocks.blocks(before)].find(([, block]) => block.get("sys:flavour") === "affine:paragraph")!
    before.transact(() => {
      for (const block of blocks.blocks(before).values()) {
        const list = block.get("sys:children") as Y.Array<string>
        const at = list.toArray().indexOf(id)
        if (at >= 0) list.delete(at, 1)
      }
      blocks.blocks(before).delete(id)
    })
    remover.send(noteFrame(NOTE_FRAME.update, made[0]!))
    await remover.saved(1)
    const handed = (page: Page) => page.notices("unplaced").flatMap((one) => one.items)
    await mine.until(() => handed(mine).length > 0)
    await theirs.until(() => handed(theirs).length > 0)
    // One item a stretch, and no block named where the words went with the whole of theirs.
    const only = (...texts: string[]) => texts.map((text) => ({ id: expect.any(String), block: null, text }))
    expect(handed(mine)).toEqual(only("m", "n"))
    expect(handed(theirs)).toEqual(only("O", "P"))
    // Waiting still after access was taken and given anew, which sees nothing from before: their own, and no more.
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(note, w.mo.slot)
    w.share(note, w.mo, "read")
    const again = await w.open(w.mo, note)
    await again.until(() => handed(again).length > 0)
    expect(handed(again)).toEqual(only("m", "n"))
  }, 30_000)

  it("are kept, and told again at each opening of theirs and to nobody else, until dismissed", async () => {
    const { page, typed, note } = await late("waits-to-be-put-somewhere")
    // Gone before it can have heard anything of it.
    page.send(typed)
    page.close()
    await page.closed
    await expect.poll(() => waiting(note).length, { timeout: 10_000 }).toBe(1)
    const again = await w.open(w.op, note)
    expect(again.heard.map((one) => one.type)).toEqual(["hello", "here", "unplaced", "sync:0", "sync:1"])
    expect(again.notices("unplaced")[0]!.items).toEqual([{ id: waiting(note)[0], block: expect.any(String), text: "waits-to-be-put-somewhere" }])
    const theirs = await w.open(w.mo, note)
    expect(theirs.notices("unplaced")).toEqual([])
    expect(theirs.bytes()).not.toContain("waits-to-be-put-somewhere")
  })

  it("are all told at an opening, those stored before their person had an account among them", async () => {
    const { page, typed, note } = await late("typed-with-the-account")
    page.send(typed)
    await page.saved(1)
    w.db.prepare(`INSERT INTO human_note_unplaced (id, note_id, person, block, text, typist_known, at)
      VALUES ('from-before', ?, '@operator', NULL, 'typed-before-it', 1, '2000-01-01T00:00:00.000Z')`).run(note)
    const again = await w.open(w.op, note)
    const listed = again.notices("unplaced").flatMap((each) => each.items.map((item) => item.text))
    expect(listed.sort()).toEqual(["typed-before-it", "typed-with-the-account"])
    // Nobody else holds that name.
    expect((await w.open(w.mo, note)).notices("unplaced")).toEqual([])
  })

  it("are not told again across a break in access, where nothing says who typed them", async () => {
    const { page, typed, note } = await late("who-typed-this", w.mo)
    page.send(typed)
    await page.saved(1)
    const [row] = waiting(note)
    w.db.prepare("UPDATE human_note_unplaced SET typist_known = 0 WHERE id = ?").run(row)
    const before = await w.open(w.mo, note)
    expect(before.notices("unplaced").flatMap((each) => each.items.map((item) => item.text))).toEqual(["who-typed-this"])
    w.db.prepare("DELETE FROM human_note_people WHERE note_id = ? AND person = ?").run(note, w.mo.slot)
    await pause(5)
    w.share(note, w.mo, "edit")
    const after = await w.open(w.mo, note)
    expect(after.notices("unplaced")).toEqual([])
    expect(after.bytes()).not.toContain("who-typed-this")
    expect((await w.request(w.mo, "DELETE", `/api/human-notes/${note}/unplaced/${row}`)).status).toBe(404)
    expect(waiting(note)).toEqual([row])
  })

  it("are not lost to a connection dropped between the two, and the update sent again doubles nothing", async () => {
    const { page, typed, note } = await late("told-then-cut-off")
    // Gone the moment they arrive, before the page can count on any `saved`.
    page.socket.on("message", () => { if (page.notices("unplaced").length) page.socket.terminate() })
    page.send(typed)
    await page.closed
    const [told] = page.notices("unplaced")[0]!.items
    const again = await w.open(w.op, note)
    expect(again.notices("unplaced").flatMap((each) => each.items)).toEqual([told])
    // The page kept the update, having no `saved` for it, and sends it again.
    again.send(typed)
    await again.saved(1)
    expect(again.notices("unplaced")).toHaveLength(1)
    expect(waiting(note)).toEqual([told!.id])
    expect(await drawn(note)).not.toContain("told-then-cut-off")
  })

  it("are told to somebody whose access ended before the answer, and nothing else of the note with them", async () => {
    const { page, typed, note } = await late("typed-before-access-ended", w.mo)
    const held = gateway.notes!.open(note)
    const { tellNoteChanged } = await import("../events.js")
    // Taken back once the gateway has let the update in, and the page's close begun, before it is answered.
    const off = held.listen({
      changed: () => {
        w.db.prepare("DELETE FROM human_note_people WHERE note_id = ?").run(note)
        tellNoteChanged(() => {}, note, "updated")
      },
    })
    const heard = page.heard.length
    page.send(typed)
    expect(await page.closed).toBe(NOTE_CLOSE.denied)
    off()
    held.release()
    expect(page.heard.slice(heard).map((one) => one.type)).toEqual(["unplaced", "saved"])
    const [items] = page.notices("unplaced").map((each) => each.items)
    expect(items).toEqual([{ id: expect.any(String), block: expect.any(String), text: "typed-before-access-ended" }])
  })

  it("are told even while the gateway is closing that page", async () => {
    const { page, typed } = await late("stranded-as-it-closed")
    page.send(typed)
    // No frame at all, so the close begins while the update before it is still with the helper.
    page.send(Uint8Array.of(77))
    expect(await page.closed).toBe(NOTE_CLOSE.refused)
    expect(order(page)).toEqual(["unplaced", "saved"])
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
    const agent = { who: { id: "agent:alice", name: "alice", kind: "agent" }, blocks: [expect.any(String)] }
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

  it("lets one note have only so many pages, whoever they are", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "read")
    w.share(note, w.eve, "read")
    const pages = [w.op, w.mo].flatMap((who) => Array.from({ length: 32 }, () => w.page(who, note)))
    await Promise.all(pages.map((page) => page.asked))
    const over = w.page(w.eve, note)
    expect(await over.closed).toBe(NOTE_CLOSE.spent)
    // Turned away before `hello`, as the limit does it, whatever else this person has spent.
    expect(over.heard).toEqual([])
  }, 30_000)

  it("counts a page against its person until its connection is gone, not only until it lets the note go", async () => {
    const note = await w.make(w.mo)
    const pages: Page[] = []
    for (let opened = 0; opened < 32; opened++) pages.push(await w.open(w.mo, note))
    // One that is being closed and never answers.
    pages[0]!.socket.pause()
    pages[0]!.send(new Uint8Array([99]))
    await pause(200)
    expect(await w.page(w.mo, note).closed).toBe(NOTE_CLOSE.spent)
    pages[0]!.socket.resume()
  }, 30_000)

  it("does not read a frame much past the largest update, and keeps what it had taken", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    type(page, "kept-before-the-flood")
    await page.saved(1)
    page.send(new Uint8Array(NOTE_MAX_UPDATE_BYTES + 128 * 1024))
    expect(await page.closed).toBe(NOTE_CLOSE.tooBig)
    expect(await drawn(note)).toContain("kept-before-the-flood")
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

  it("counts what one person's pages have not read over all of them", async () => {
    const note = await w.make(w.op)
    const filler = await w.open(w.op, note)
    type(filler, "y".repeat(1_500_000))
    await filler.saved(1)
    const before = new Set(serverSide.wss!.clients)
    const theirs = () => [...serverSide.wss!.clients].filter((one) => !before.has(one))
    // Four pages with 30 MB each on the way: none too much by itself.
    const slow: Page[] = []
    for (let made = 0; made < 4; made++) {
      const page = await w.open(w.op, note)
      page.socket.pause()
      for (let asked = 0; asked < 20; asked++) page.send(stepOne(new Y.Doc()))
      slow.push(page)
    }
    await pause(4_000)
    expect(theirs().length).toBeLessThan(slow.length)
    // What they may have, and the one answer that takes them past it.
    expect(theirs().reduce((sum, one) => sum + one.bufferedAmount, 0)).toBeLessThan(MAX_UNSENT_BYTES + 2_000_000)
    for (const page of slow) page.socket.resume()
  }, 60_000)

  it("reads one person no further once their pages together are far ahead, and then reads all of it", async () => {
    const note = await w.make(w.op)
    const pages = [await w.open(w.op, note), await w.open(w.op, note)]
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || !slow) return undefined
      slow = false
      return 3_000
    }
    // Neither alone is past what one may have unanswered.
    for (const page of pages) for (let typed = 0; typed < 200; typed++) type(page, "a")
    while (![...serverSide.wss!.clients].some((one) => one.isPaused)) await pause(10)
    for (const page of pages) await page.saved(200)
    expect([...serverSide.wss!.clients].filter((one) => one.isPaused)).toEqual([])
  }, 30_000)

  it("reads every page of theirs again once they are no longer ahead, one already answered included", async () => {
    const held = await w.make(w.op)
    const bulk = await w.open(w.op, held)
    const aside = await w.open(w.op, await w.make(w.op))
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || message.note !== held || !slow) return undefined
      slow = false
      return 3_000
    }
    for (let typed = 0; typed < 300; typed++) type(bulk, "a")
    while (![...serverSide.wss!.clients].some((one) => one.isPaused)) await pause(10)
    // Read, answered while the other page still has them ahead, and with more behind it that is not read yet.
    type(aside, "one")
    await aside.saved(1)
    type(aside, "two")
    await aside.saved(2)
    await bulk.saved(300)
  }, 30_000)

  it("does not take a page for dead while it has stopped reading it", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || !slow) return undefined
      slow = false
      return 8_000
    }
    // Further ahead than the gateway reads, so that what the page answers a ping with waits behind the rest.
    for (let typed = 0; typed < 300; typed++) type(page, "a")
    const held = () => [...serverSide.wss!.clients].find((one) => one.isPaused)
    await page.until(() => page.socket.bufferedAmount === 0)
    while (!held()) await pause(10)
    const end = held()!
    expect(sweepHeartbeat([end]).terminated).toBe(0)
    // Heard from again before the next sweep is due, though nothing it sends is being read.
    await page.until(() => page.socket.bufferedAmount === 0)
    while (!(end as HeartbeatSocket).isAlive && end.isPaused) await pause(50)
    expect(end.isPaused).toBe(true)
    expect(sweepHeartbeat([end]).terminated).toBe(0)
    await page.saved(300)
    expect(page.code()).toBeUndefined()
  }, 30_000)

  it("leaves a page it is reading to answer the heartbeat for itself", async () => {
    await w.open(w.op, await w.make(w.op))
    const end = [...serverSide.wss!.clients].at(-1) as HeartbeatSocket
    end.isAlive = false
    // Past the next time access is asked again, which is when a page that is not being read is marked.
    await pause(4_500)
    expect(end.isAlive).toBe(false)
  }, 20_000)

  it("does not close ahead of the saved of what is still being applied", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || !slow) return undefined
      slow = false
      return 13_000
    }
    type(page, "still-being-applied")
    // A frame of no known kind, for which the page is closed and offers back what it was not told is saved.
    page.send(new Uint8Array([99]))
    expect(await page.closed).toBe(NOTE_CLOSE.refused)
    expect(page.notices("saved").at(-1)?.upTo).toBe(1)
    expect(await drawn(note)).toContain("still-being-applied")
  }, 30_000)

  it("waits out an apply of over 30 seconds, says nothing of failure, and takes the words once", async () => {
    const note = await w.make(w.op)
    w.share(note, w.mo, "read")
    const page = await w.open(w.op, note)
    let slow = true
    faults.lasts = (message) => {
      if (message.kind !== "apply" || !slow) return undefined
      slow = false
      return 34_000
    }
    let made!: Uint8Array
    page.doc.once("update", (update: Uint8Array) => (made = update))
    type(page, "slow-to-apply")
    const typed = Date.now()
    // What needs nothing of the helper still goes: who has come, and the answer to a ping.
    const other = w.page(w.mo, note)
    await page.until(() => page.notices("here").at(-1)!.people.length === 2)
    await pause(31_000)
    const ponged = new Promise((resolve) => page.socket.once("pong", resolve))
    page.socket.ping()
    await ponged
    expect(page.code()).toBeUndefined()
    expect([...page.notices("saved"), ...page.notices("refused")]).toEqual([])
    // What a page does after 30 seconds unconfirmed: it leaves, comes back and sends the same again.
    page.close()
    const again = w.page(w.op, note)
    await again.until(() => again.notices("hello").length === 1 && again.notices("here").length > 0)
    expect(Date.now() - typed).toBeLessThan(34_000)
    await again.load()
    again.send(noteFrame(NOTE_FRAME.update, made))
    await again.saved(1)
    expect((await drawn(note)).split("slow-to-apply")).toHaveLength(2)
    await other.load()
    expect(wordsIn(other)).toBe("slow-to-apply")
    expect(other.code()).toBeUndefined()
    expect(again.code()).toBeUndefined()
  }, 60_000)

  it("closes a removed account's page", async () => {
    const note = await w.make(w.mo)
    const page = await w.open(w.mo, note)
    expect((await w.request(w.op, "DELETE", `/api/people/${w.mo.id}`)).status).toBe(200)
    expect(await page.closed).toBe(NOTE_CLOSE.signedOut)
  })

  it("says what is saved, then closes, when the gateway stops, and soon whatever a page does", async () => {
    const note = await w.make(w.op)
    const page = await w.open(w.op, note)
    // One that reads nothing, so that its close is never answered.
    const asleep = await w.open(w.op, note)
    asleep.socket.pause()
    type(page, "just-before-the-stop")
    // Read by the gateway, and not yet on the disk.
    await page.until(() => page.socket.bufferedAmount === 0)
    await pause(20)
    const stopped = Date.now()
    await w.stopGateway()
    // A gateway that takes 5 seconds to stop is ended where it is, and other things stop before and after the pages.
    expect(Date.now() - stopped).toBeLessThan(1_800)
    expect(await page.closed).toBe(1012)
    expect(page.notices("saved").at(-1)?.upTo).toBe(1)
    expect(stored(note)).toContain("just-before-the-stop")
  }, 30_000)
})
