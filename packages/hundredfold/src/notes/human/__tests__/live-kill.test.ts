/**
 * A gateway killed in the middle of typing, at random moments. It starts again, the note loads, and nothing is missing
 * that an open page does not still have to send again. Nothing it called saved is missing from the disk.
 *
 * NOTES_KILL_ROUNDS and NOTES_SEED run it longer, or again.
 */
import { fork, type ChildProcess } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, blocks, children, diff, loaded, Page as EditorPage, PERSON, plain, textOf,
  writeStart, yes,
} from "./live-world.js"
import { random, type Random } from "./note-random.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "../../../..")

let folder: string
let script: string
/** The notes helper, built beside it. */
let helper: string

/** Which write for late words a helper built to die does so before. */
const DIE_AT = [0, 1]
const dying = (dieAt: number): string => path.join(folder, `helper-dies-${dieAt}.mjs`)

beforeAll(async () => {
  // Inside the package, so that the bundle finds what it leaves outside.
  folder = path.join(ROOT, "node_modules/.cache", `notes-kill-${process.pid}-${Date.now()}`)
  script = path.join(folder, "gateway.mjs")
  helper = path.join(folder, "helper.mjs")
  const bundle = (entry: string, outfile: string, define?: Record<string, string>) => build({
    entryPoints: [entry], outfile, bundle: true, format: "esm", platform: "node", packages: "external", logLevel: "error",
    define,
  })
  await bundle(path.join(HERE, "live-kill-gateway.ts"), script)
  await bundle(path.join(HERE, "../helper-entry.ts"), helper)
  for (const dieAt of DIE_AT) {
    await bundle(path.join(HERE, "live-kill-helper.ts"), dying(dieAt), { NOTES_DIE_AT: String(dieAt) })
  }
}, 60_000)

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true })
  __closeDbForTest()
})

interface Sent {
  number: number
  update: Uint8Array
  /** The gateway's number for it, once applied. */
  seq?: number
}

interface Page {
  doc: Y.Doc
  /** What the gateway has not called saved, in the order it was made. */
  unconfirmed: Sent[]
  made: number
}

const encode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64")
const decode = (text: string): Buffer => Buffer.from(text, "base64")

function openPage(state: Uint8Array): Page {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state, "gateway")
  blocks(doc)
  const page: Page = { doc, unconfirmed: [], made: 0 }
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "gateway") page.unconfirmed.push({ number: ++page.made, update })
  })
  return page
}

/** How many of the updates hold something, a deletion included, that `doc` does not have. */
function lacking(doc: Y.Doc, updates: Uint8Array[]): number {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  let before = encode(Y.encodeStateAsUpdate(copy))
  let lacks = 0
  for (const update of updates) {
    Y.applyUpdate(copy, update)
    const after = encode(Y.encodeStateAsUpdate(copy))
    if (after !== before || copy.store.pendingStructs || copy.store.pendingDs) lacks++
    before = after
  }
  return lacks
}

function edit(doc: Y.Doc, rng: Random, word: string): void {
  const written = children(doc, "note").toArray().filter((id) => blocks(doc).get(id)?.get("prop:text") instanceof Y.Text)
  const roll = written.length ? rng.below(10) : 0
  if (roll === 0) return addParagraph(doc, `b${word}`, word)
  const id = rng.pick(written)
  const text = textOf(doc, id)
  if (roll === 1 && written.length > 2) {
    doc.transact(() => {
      children(doc, "note").delete(children(doc, "note").toArray().indexOf(id), 1)
      blocks(doc).delete(id)
    })
  } else if (roll === 2 && text.length) {
    const at = rng.below(text.length)
    text.delete(at, 1 + rng.below(Math.min(4, text.length - at)))
  } else {
    text.insert(rng.below(text.length + 1), `${word} `)
  }
}

interface Gateway {
  process: ChildProcess
  state: Uint8Array
  stopped: Promise<void>
}

/** Starts the process and passes what it says to the pages. */
function start(file: string, noteId: string, pages: Page[]): Promise<Gateway> {
  const child = fork(script, [file, noteId, helper], { env: process.env, stdio: ["ignore", "ignore", "pipe", "ipc"] })
  let errors = ""
  child.stderr!.on("data", (chunk) => (errors += chunk))
  const stopped = new Promise<void>((resolve) => child.on("exit", () => resolve()))
  return new Promise((resolve, reject) => {
    child.on("exit", (code) => code && reject(new Error(errors)))
    child.on("message", (message: any) => {
      if (message.type === "ready") resolve({ process: child, state: decode(message.state), stopped })
      if (message.type === "changed") {
        pages.forEach((page, i) => i !== message.from && Y.applyUpdate(page.doc, decode(message.update), "gateway"))
      }
      if (message.type === "applied") {
        expect(message.result, errors).not.toHaveProperty("refused")
        const sent = pages[message.page].unconfirmed.find((one) => one.number === message.number)
        if (sent && "seq" in message.result) sent.seq = message.result.seq
      }
      if (message.type === "saved") {
        for (const page of pages) {
          page.unconfirmed = page.unconfirmed.filter((one) => one.seq === undefined || one.seq > message.seq)
        }
      }
    })
  })
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe("a gateway killed while two people type", () => {
  it("loses nothing that was called saved, and nothing an open page still has", async () => {
    const seed = Number(process.env.NOTES_SEED ?? Date.now() % 1e9)
    const rounds = Number(process.env.NOTES_KILL_ROUNDS ?? 12)
    const rng = random(seed)
    const db = initDb()
    const noteId = addNoteRow(db)
    const setup = testNotes(db)
    const note = setup.open(noteId)
    await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
    const pages = [openPage(await diff(note)), openPage(await diff(note))]
    await setup.close()
    /** What was called saved while the last process lived. */
    let confirmed: Uint8Array[] = []
    let called = 0
    let words = 0
    let killedWithUnsaved = 0

    for (let round = 0; round <= rounds; round++) {
      const gateway = await start(db.name, noteId, pages)
      const started = new Y.Doc()
      Y.applyUpdate(started, gateway.state)
      const at = `seed ${seed}, round ${round}`
      expect(lacking(started, confirmed), `${at}: called saved and not there`).toBe(0)
      confirmed = []
      // The process may have been killed between the edit and the send, which is what the page keeps it for.
      const send = (page: number, sent: { number: number; update: Uint8Array }): void => {
        if (!gateway.process.connected) return
        gateway.process.send({ page, number: sent.number, update: encode(sent.update) }, undefined, {}, () => {})
      }

      // Each page sends again what it has not heard was saved, one by one, and then syncs. Either may be first.
      const order = rng.chance(0.5) ? [0, 1] : [1, 0]
      for (const sent of order.flatMap((i) => pages[i].unconfirmed)) sent.seq = undefined
      for (const i of order) pages[i].unconfirmed.forEach((sent) => send(i, sent))
      for (const i of order) {
        const missing = Y.encodeStateAsUpdate(pages[i].doc, Y.encodeStateVectorFromUpdate(gateway.state))
        send(i, { number: -1, update: missing })
      }
      // Everything sent in this round, to see which of it was called saved before the end.
      const sentNow = new Set(pages.flatMap((page) => page.unconfirmed))

      if (round === rounds) {
        // The note is compared with the pages, so everything sent is let in first: on a busy machine that takes a while.
        const started = Date.now()
        const unanswered = () => pages.some((page) => page.unconfirmed.some((one) => one.seq === undefined))
        while (unanswered() && Date.now() - started < 120_000) await pause(10)
        await pause(600)
        gateway.process.kill("SIGKILL")
        await gateway.stopped
        break
      }

      let alive = true
      const kill = setTimeout(() => {
        alive = false
        if (pages.some((page) => page.unconfirmed.length)) killedWithUnsaved++
        gateway.process.kill("SIGKILL")
      }, 20 + rng.below(700))
      while (alive) {
        const i = rng.below(2)
        const count = pages[i].unconfirmed.length
        edit(pages[i].doc, rng, `w${++words}`)
        pages[i].unconfirmed.slice(count).forEach((sent) => {
          sentNow.add(sent)
          send(i, sent)
        })
        await pause(rng.below(15))
      }
      clearTimeout(kill)
      await gateway.stopped
      const still = new Set(pages.flatMap((page) => page.unconfirmed))
      for (const sent of sentNow) if (!still.has(sent)) confirmed.push(sent.update)
      called += confirmed.length
    }

    const last = testNotes(db)
    const after = await loaded(last.open(noteId))
    await last.close()
    // Both pages' words are all there: the note is what the pages hold.
    for (const page of pages) expect(plain(after), `seed ${seed}`).toEqual(plain(page.doc))
    expect(called, `seed ${seed}: nothing was ever called saved`).toBeGreaterThan(0)
    expect(killedWithUnsaved, `seed ${seed}: never killed with anything unsaved`).toBeGreaterThan(0)
    if (process.env.NOTES_KILL_ROUNDS) {
      console.log(`${rounds} kills, ${killedWithUnsaved} with words unsaved, ${words} edits, ${called} called saved`)
    }
  }, 600_000)
})

/** The paragraph `first` made a task, as the editor does it: a new block in the old one's place. */
const turn = (doc: Y.Doc): void =>
  doc.transact(() => {
    const list = children(doc, "note")
    const words = new Y.Text(textOf(doc, "first").toString())
    addBlock(doc, "task", "affine:list", undefined, { "prop:type": "todo", "prop:text": words })
    list.insert(list.toArray().indexOf("first"), ["task"])
    list.delete(list.toArray().indexOf("first"), 1)
    blocks(doc).delete("first")
  })

/** Hands one update to a gateway that is to die moving late words, and waits for it to be gone. */
async function sentToOneThatDies(file: string, noteId: string, update: Uint8Array, dieAt: number): Promise<string> {
  const child = fork(script, [file, noteId, dying(dieAt)], { env: process.env, stdio: ["ignore", "ignore", "pipe", "ipc"] })
  const gone = new Promise<string>((resolve) => child.on("exit", (code, signal) => resolve(signal ?? String(code))))
  child.on("message", (message: any) => {
    if (message.type === "ready") child.send({ page: 0, number: 1, update: encode(update), oneAction: true })
  })
  return gone
}

describe("a gateway killed while it moves words that arrived late", () => {
  const words = (doc: Y.Doc): Record<string, string> =>
    Object.fromEntries(
      [...blocks(doc)].flatMap(([id, block]) => {
        const text = block.get("prop:text")
        return text instanceof Y.Text && text.length ? [[id, text.toString()]] : []
      }),
    )

  it.each([
    ["between the update and the first write", 0],
    ["after the first write", 1],
  ])("has nothing of the update %s, and moves the words when the page sends it again", async (_when, dieAt) => {
    const db = initDb()
    const noteId = addNoteRow(db)
    const setup = testNotes(db)
    const note = setup.open(noteId)
    await note.write(PERSON, writing((doc) => ({ result: (writeStart(doc), textOf(doc, "first").insert(0, "milk")) })), yes, "made")
    const late = (await EditorPage.open(note)).make(turn)
    await (await EditorPage.open(note, { person: "user:2" })).send(note, (doc) => textOf(doc, "first").insert(4, " eggs"))
    await setup.close()

    expect(await sentToOneThatDies(db.name, noteId, late[0], dieAt)).toBe("SIGKILL")

    const after = testNotes(db)
    const again = after.open(noteId)
    expect(words(await loaded(again))).toEqual({ first: "milk eggs" })
    await again.apply(late[0], PERSON, { oneAction: true })
    expect(words(await loaded(again))).toEqual({ task: "milk eggs" })
    await after.close()
  }, 60_000)
})
