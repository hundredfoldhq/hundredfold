/**
 * A helper that ends, or takes too long: what is refused, what goes on, and that no accepted word is lost or stands
 * twice. Also what one person, and one note, may take of it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { HEAP_HIGH } from "../helper-host.js"
import type { ToHelper } from "../helper-protocol.js"
import { GUARD } from "../live-guard.js"
import type { Aftermath, Author, Listener, LiveNote, LiveNotes } from "../live.js"
import { testNotes, writing, type Faults, type Running } from "./in-process.js"
import {
  addNoteRow, addParagraph, diff, loaded, onDisk, Page, PERSON, textOf, writeStart, yes,
} from "./live-world.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes
let started: Running[]
let faults: Faults

beforeAll(() => {
  db = initDb()
})
beforeEach(() => {
  vi.useFakeTimers()
  started = []
  faults = {}
  live = testNotes(db, {
    dies: (message) => faults.dies?.(message),
    takes: (message) => faults.takes?.(message),
    holds: (message) => faults.holds?.(message),
    sees: (message) => faults.sees?.(message),
  }, started)
})
afterEach(async () => {
  faults = {}
  await live.close()
  vi.useRealTimers()
})
afterAll(() => __closeDbForTest())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const person = (name: string): Author => ({ person: `user:${name}` })
const words = (doc: Y.Doc): string => textOf(doc, "first").toString()
const type = (typed: string) => (doc: Y.Doc) => textOf(doc, "first").insert(0, typed)

async function fresh(): Promise<{ id: string; note: LiveNote }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  return { id, note }
}

/** A connection of one person's, with a page. */
async function connect(note: LiveNote, by: Author = PERSON): Promise<{ page: Page; stopped: string[]; listener: Listener }> {
  const stopped: string[] = []
  const listener: Listener = { stopped: (why) => stopped.push(why) }
  note.listen(listener, by)
  const page = await Page.open(note, by)
  page.connection = listener
  return { page, stopped, listener }
}

/** Ends the helper at every message of this kind about this note. */
const endsAt = (kind: ToHelper["kind"], id: string, how: "crash" | "memory" | "slow" = "crash"): void => {
  faults.dies = (message) => (message.kind === kind && message.note === id ? { how } : undefined)
}

describe("work that throws after it has begun to write", () => {
  it("leaves the stored note, the pages and the next work as if it had never run", async () => {
    const { id, note } = await fresh()
    let heard = 0
    note.listen({ changed: () => void heard++ }, PERSON)
    const broken = writing((doc) => {
      textOf(doc, "first").insert(0, "half ")
      throw new Error("broke off")
    })
    await expect(note.write(PERSON, broken, yes)).rejects.toThrow("broke off")
    await pass(1_000)
    expect([heard, words(onDisk(db, id)), words(await loaded(note))]).toEqual([0, "", ""])
    await note.write(PERSON, writing((doc) => ({ result: textOf(doc, "first").insert(0, "next ") })), yes)
    expect([words(onDisk(db, id)), words(await loaded(note))]).toEqual(["next ", "next "])
  })
})

describe("a helper that ends", () => {
  it("is followed by one that is given what was accepted and not yet written", async () => {
    const { id, note } = await fresh()
    const { page } = await connect(note)
    await page.send(note, type("held "))
    expect(words(onDisk(db, id))).toBe("")
    started.at(-1)!.end("crash")
    await pass(0)
    expect(words(await loaded(note))).toBe("held ")
    expect(started).toHaveLength(2)
    await pass(250)
    expect(words(onDisk(db, id))).toBe("held ")
  })

  it("refuses what it was at, drops all that connection sent after it, and nothing of other notes", async () => {
    const bad = await fresh()
    const good = await fresh()
    const one = await connect(bad.note)
    const two = await connect(good.note, person("2"))
    await one.page.send(bad.note, type("original "))
    endsAt("apply", bad.id)
    // A paste, then a cut of everything, sent one behind the other.
    const [paste] = one.page.make(type("pasted "))
    const [cut] = one.page.make((doc) => textOf(doc, "first").delete(0, textOf(doc, "first").length))
    const sent = [paste, cut].map((update) => bad.note.apply(update, PERSON, { from: one.listener }))
    const other = two.page.send(good.note, type("fine "))
    expect(await Promise.all(sent)).toEqual([{ refused: "busy" }, { refused: "busy" }])
    expect((await other)[0]).toHaveProperty("seq")
    expect(words(await loaded(bad.note))).toBe("original ")
    // Sent again from a new connection, in one, it ends the helper again: refused for good.
    const again = await connect(bad.note)
    expect(await bad.note.apply(Y.mergeUpdates([paste, cut]), PERSON, { from: again.listener }))
      .toEqual({ refused: "unreadable" })
    faults = {}
    // That person is turned away from this note for a while, and from no other.
    await expect(bad.note.diff(PERSON, yes)).resolves.toEqual({ refused: "spent" })
    await expect(good.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
    expect(words(await loadedBy(bad.note, person("3")))).toBe("original ")
    await pass(GUARD.awayMs + 1)
    await expect(bad.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("answers nothing for a helper given up, so that words moved by it stand once", async () => {
    const append = (): Aftermath => ({
      writes: [{ by: PERSON, write: (doc) => {
        textOf(doc, "first").insert(textOf(doc, "first").length, " moved")
        return { copies: [], replaced: [] }
      } }],
      unplaced: [],
    })
    await live.close()
    live = testNotes(db, { afterUpdate: append, dies: (message) => faults.dies?.(message) }, started)
    const { id, note } = await fresh()
    const { page, listener } = await connect(note)
    let once = true
    faults.dies = (message) => {
      if (message.kind !== "apply" || !once) return undefined
      once = false
      return { how: "crash", after: true }
    }
    const [update] = page.make(type("typed"))
    expect(await note.apply(update, PERSON, { from: listener })).toEqual({ refused: "busy" })
    const again = await connect(note)
    // The old helper's answer turns up once the new one is at work.
    const late = started.flatMap((helper) => helper.late)
    expect(late).toHaveLength(1)
    late[0]()
    expect(await note.apply(update, PERSON, { from: again.listener })).toHaveProperty("seq")
    await pass(250)
    expect(words(onDisk(db, id))).toBe("typed moved")
  })

  it("leaves other notes going when a note cannot be synced", async () => {
    const bad = await fresh()
    const good = await fresh()
    endsAt("sync", bad.id)
    await expect(bad.note.diff(PERSON, yes)).resolves.toEqual({ refused: "busy" })
    await expect(good.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("closes a note that ends it for one person after another, and turns none of them from their other notes", async () => {
    const bad = await fresh()
    const good = await fresh()
    const people = ["1", "2", "3", "4", "5"].map(person)
    const connections = await Promise.all(people.map((by) => connect(bad.note, by)))
    endsAt("apply", bad.id)
    const answers = []
    for (const [i, { page, listener }] of connections.entries()) {
      const [update] = page.make(type("x"))
      answers.push(await bad.note.apply(update, people[i], { from: listener }))
    }
    expect(answers).toEqual([
      { refused: "busy" }, { refused: "busy" }, { refused: "closed" }, { refused: "closed" }, { refused: "closed" },
    ])
    for (const { stopped } of connections.slice(3)) expect(stopped).toEqual(["closed"])
    faults = {}
    for (const by of people) await expect(good.note.diff(by, yes)).resolves.toHaveProperty("update")
    await expect(bad.note.diff(PERSON, yes)).resolves.toEqual({ refused: "closed" })
    await pass(GUARD.closedMs + 1)
    await expect(bad.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("closes a note it cannot load twice", async () => {
    const bad = await fresh()
    await live.close()
    live = testNotes(db, { dies: (message) => faults.dies?.(message) }, started)
    endsAt("load", bad.id, "memory")
    const note = live.open(bad.id)
    await expect(note.diff(PERSON, yes)).resolves.toEqual({ refused: "closed" })
    expect(words(onDisk(db, bad.id))).toBe("")
  })

  it("turns a person away from every note after it ended at three of them", async () => {
    const notes = [await fresh(), await fresh(), await fresh(), await fresh()]
    const answers = []
    for (const { id, note } of notes.slice(0, 3)) {
      const { page, listener } = await connect(note)
      endsAt("apply", id)
      const [update] = page.make(type("x"))
      answers.push(await note.apply(update, PERSON, { from: listener }))
    }
    faults = {}
    expect(answers).toEqual([{ refused: "busy" }, { refused: "busy" }, { refused: "spent" }])
    await expect(notes[3].note.diff(PERSON, yes)).resolves.toEqual({ refused: "spent" })
    await expect(notes[3].note.diff(person("2"), yes)).resolves.toHaveProperty("update")
  })

  it("keeps the note when may says no after the helper has applied, and takes the next update", async () => {
    const { id, note } = await fresh()
    const { page, listener } = await connect(note)
    const [update] = page.make(type("not allowed "))
    expect(await note.apply(update, PERSON, { from: listener, may: () => false })).toEqual({ refused: "denied" })
    expect(words(await loaded(note))).toBe("")
    const again = await connect(note)
    expect((await again.page.send(note, type("allowed")))[0]).toHaveProperty("seq")
    await pass(250)
    expect(words(onDisk(db, id))).toBe("allowed")
  })
})

describe("a helper with much in memory", () => {
  it("is told to drop the notes that have been quiet longest, which are loaded again when next needed", async () => {
    const [old, newer, newest] = [await fresh(), await fresh(), await fresh()]
    for (const { note } of [old, newer, newest]) {
      await pass(10)
      await diff(note)
    }
    const seen: string[] = []
    faults.sees = (message) => void seen.push(`${message.kind} ${message.note}`)
    faults.holds = (message) => (message.note === newest.id ? HEAP_HIGH + 1 : undefined)
    await diff(newest.note)
    await pass(0)
    expect(seen).toContain(`drop ${old.id}`)
    expect(seen).not.toContain(`drop ${newest.id}`)
    faults.holds = undefined
    seen.length = 0
    await diff(old.note)
    expect(seen).toEqual([`load ${old.id}`, `sync ${old.id}`])
  })
})

async function loadedBy(note: LiveNote, by: Author): Promise<Y.Doc> {
  const answer = await note.diff(by, yes)
  if ("refused" in answer) throw new Error(`Refused: ${answer.refused}`)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, answer.update)
  return doc
}

describe("the time the helper gives one person, and one note", () => {
  /** Every update to this note takes a little under a quarter of the budget, so that the fifth goes past it. */
  const slow = (id: string): void => {
    faults.takes = (message) => (message.kind === "apply" && message.note === id ? GUARD.budgetMs / 4 - 100 : 0)
  }

  it("turns away whoever is past it, and nobody else", async () => {
    const bad = await fresh()
    const good = await fresh()
    const one = await connect(bad.note)
    const two = await connect(good.note, person("2"))
    slow(bad.id)
    const answers = []
    for (let i = 0; i < 6; i++) answers.push((await one.page.send(bad.note, type("x")))[0])
    expect(answers.map((answer) => ("seq" in answer ? "taken" : JSON.stringify(answer)))).toEqual([
      "taken", "taken", "taken", "taken", "taken", JSON.stringify({ refused: "spent" }),
    ])
    expect(one.stopped).toEqual(["spent"])
    expect((await two.page.send(good.note, type("fine")))[0]).toHaveProperty("seq")
    await pass(GUARD.awayMs + 1)
    const again = await connect(bad.note)
    expect((await again.page.send(bad.note, type("y")))[0]).toHaveProperty("seq")
  })

  it("does not shut a reader of a slow note out of their other notes", async () => {
    const bad = await fresh()
    const good = await fresh()
    const typist = await connect(bad.note, person("2"))
    const second = await connect(bad.note, person("3"))
    const reader = await connect(bad.note)
    slow(bad.id)
    for (let i = 0; i < 3; i++) {
      await typist.page.send(bad.note, type("x"))
      await second.page.send(bad.note, type("y"))
    }
    expect(reader.stopped).toEqual(["spent"])
    await expect(bad.note.diff(PERSON, yes)).resolves.toEqual({ refused: "spent" })
    await expect(good.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("leaves a paste of a thousand paragraphs well inside it", async () => {
    const { note } = await fresh()
    const { page, stopped, listener } = await connect(note)
    const [update] = page.make((doc) => doc.transact(() => {
      for (let i = 0; i < 1_000; i++) addParagraph(doc, `p${i}`, "some ordinary words of a pasted page")
    }))
    const before = process.cpuUsage()
    expect(await note.apply(update, PERSON, { from: listener })).toHaveProperty("seq")
    const { user, system } = process.cpuUsage(before)
    expect(stopped).toEqual([])
    expect((user + system) / 1000).toBeLessThan(GUARD.budgetMs / 4)
  }, 60_000)

  it("leaves ten people typing in one note well inside it", async () => {
    const { note } = await fresh()
    const people = Array.from({ length: 10 }, (_, i) => person(String(i)))
    const connections = await Promise.all(people.map((by) => connect(note, by)))
    let spent = 0
    faults.takes = () => undefined
    for (let round = 0; round < 40; round++) {
      for (const [i, { page, listener }] of connections.entries()) {
        const [update] = page.make((doc) => addParagraph(doc, `p${i}-${round}`, "typed words"))
        const before = process.cpuUsage()
        expect(await note.apply(update, people[i], { from: listener })).toHaveProperty("seq")
        const { user, system } = process.cpuUsage(before)
        spent += (user + system) / 1000
      }
    }
    for (const { stopped } of connections) expect(stopped).toEqual([])
    // 400 keystrokes' worth, which is far under what a minute of this would be allowed.
    expect(spent).toBeLessThan(GUARD.budgetMs / 2)
    await diff(note)
  }, 60_000)
})

describe("shutting down", () => {
  it("writes what was asked before it, and takes nothing asked after", async () => {
    const { id, note } = await fresh()
    const { page, listener } = await connect(note)
    const [before] = page.make(type("before "))
    const [after] = page.make(type("after "))
    const first = note.apply(before, PERSON, { from: listener })
    const closing = live.close()
    const second = note.apply(after, PERSON, { from: listener })
    await closing
    expect(await first).toHaveProperty("seq")
    expect(await second).toEqual({ refused: "gone" })
    expect(words(onDisk(db, id))).toBe("before ")
  })
})
