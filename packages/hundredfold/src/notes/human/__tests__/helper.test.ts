/**
 * A helper that ends, or takes too long: what is refused, what goes on, and that no accepted word is lost or stands
 * twice. Also what one person, and one note, may take of it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { HEAP_HIGH, WALL_MS, type Ended } from "../helper-host.js"
import { CPU_ALLOWANCE_MS, type ToHelper } from "../helper-protocol.js"
import { GUARD, Guard } from "../live-guard.js"
import { createLiveNotes, type Aftermath, type Author, type Listener, type LiveNote, type LiveNotes } from "../live.js"
import { inProcess, reading, testNotes, writing, type Faults, type Running } from "./in-process.js"
import {
  addNoteRow, addParagraph, children, diff, loaded, onDisk, Page, PERSON, textOf, writeStart, yes,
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
    lasts: (message) => faults.lasts?.(message),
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

async function fresh(by: Author = PERSON): Promise<{ id: string; note: LiveNote }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(by, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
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
const endsAt = (kind: ToHelper["kind"], id: string, how: Ended = "crash"): void => {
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
    // Refused for good, so that the page does not send it again.
    expect(await Promise.all(sent)).toEqual([{ refused: "large" }, { refused: "large" }])
    expect((await other)[0]).toHaveProperty("seq")
    expect(words(await loaded(bad.note))).toBe("original ")
    // Sent again all the same, in one, it ends the helper again: they may change nothing for a while, and still read.
    const again = await connect(bad.note)
    expect(await bad.note.apply(Y.mergeUpdates([paste, cut]), PERSON, { from: again.listener }))
      .toEqual({ refused: "large" })
    faults = {}
    for (const { note } of [bad, good]) {
      const { page } = await connect(note)
      expect(await page.send(note, type("no "))).toEqual([{ refused: "spent" }])
    }
    expect(words(await loaded(bad.note))).toBe("original ")
    await pass(GUARD.barsMs[0] + 1)
    const { page } = await connect(good.note)
    expect((await page.send(good.note, type("again ")))[0]).toHaveProperty("seq")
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
    expect(await note.apply(update, PERSON, { from: listener })).toEqual({ refused: "large" })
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
      { refused: "large" }, { refused: "large" }, { refused: "closed" }, { refused: "closed" },
      { refused: "closed" },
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

describe("a message that takes long", () => {
  it("is allowed no more than a minute allows, and has twice its processor time to be answered in", () => {
    // What applies a change and what closes its record, and some over.
    expect(GUARD.budgetMs).toBeGreaterThan(2 * CPU_ALLOWANCE_MS)
    expect(WALL_MS).toBeGreaterThanOrEqual(2 * CPU_ALLOWANCE_MS)
  })

  it("leaves its sender's next words taken, where a change and its record each took all one may", async () => {
    const { note } = await fresh()
    const first = await connect(note)
    faults.takes = (message) => (message.kind === "apply" || message.kind === "close" ? CPU_ALLOWANCE_MS - 1 : 1)
    expect((await first.page.send(note, type("large ")))[0]).toHaveProperty("seq")
    // Their leaving closes the record of it.
    const closed: string[] = []
    faults.sees = (message) => void closed.push(message.kind)
    const off = note.listen(first.listener, PERSON)
    off()
    await note.stateVector(PERSON)
    expect(closed).toContain("close")
    faults.takes = () => 1
    const again = await connect(note)
    expect((await again.page.send(note, type("next ")))[0]).toHaveProperty("seq")
    expect([first.stopped, again.stopped]).toEqual([[], []])
    expect(words(await loaded(note))).toBe("next large ")
  })

  it("keeps what others type waiting, then takes all of it in order, and tells nobody of a failure", async () => {
    const { id, note } = await fresh()
    const slow = await connect(note)
    await slow.page.send(note, type("here "))
    const other = await connect(note, person("2"))
    // As long as the gateway waits for an answer, all but.
    let applied = 0
    faults.lasts = (message) => (message.kind === "apply" && !applied++ ? WALL_MS - 1 : 0)
    const answers: unknown[] = []
    const large = slow.page.send(note, type("large ")).then((sent) => answers.push(...sent))
    await pass(0)
    const typed = ["a", "b", "c"].map((letter) => other.page
      .send(note, (doc) => textOf(doc, "first").insert(textOf(doc, "first").length, letter))
      .then((sent) => answers.push(...sent)))
    await pass(WALL_MS - 2)
    expect(answers).toEqual([])
    expect([slow.stopped, other.stopped]).toEqual([[], []])
    await pass(1)
    await Promise.all([large, ...typed])
    expect(answers).toHaveLength(4)
    for (const answer of answers) expect(answer).toHaveProperty("seq")
    expect([slow.stopped, other.stopped, started.length]).toEqual([[], [], 1])
    expect(words(await loaded(note))).toBe("large here abc")
    await pass(250)
    expect(words(onDisk(db, id))).toBe("large here abc")
  })
})

describe("somebody who keeps ending the helper", () => {
  /** Makes the notes, so that being turned away is not in the way of that. */
  const MAKER = person("maker")

  /** Sends what ends the helper, to a note of its own, and answers with what that was told. */
  async function ends(by: Author = PERSON): Promise<unknown> {
    const { id, note } = await fresh(MAKER)
    const { page, listener } = await connect(note, by)
    endsAt("apply", id)
    const [update] = page.make(type("x"))
    const answer = await note.apply(update, by, { from: listener })
    faults = {}
    return answer
  }

  /** Whether a change of theirs to some other note is taken. */
  async function mayChange(by: Author = PERSON): Promise<boolean> {
    const { note } = await fresh(MAKER)
    const answer = await note.write(by, writing((doc) => ({ result: void type("y ")(doc) })), yes)
    if ("seq" in answer) return true
    expect(answer).toEqual({ refused: "spent" })
    return false
  }

  const [first, second, third] = GUARD.barsMs

  it("may change nothing for longer each time, from the second, and starts over after a day", async () => {
    // Once is no more than that: what did it is refused for good, and no more of theirs is.
    expect(await ends()).toEqual({ refused: "large" })
    expect(await mayChange()).toBe(true)
    for (const wait of [first, second, third, third]) {
      expect(await ends()).toEqual({ refused: "large" })
      await pass(wait - 1_000)
      expect(await mayChange()).toBe(false)
      expect(await mayChange(person("2"))).toBe(true)
      await pass(2_000)
      expect(await mayChange()).toBe(true)
    }
    vi.setSystemTime(Date.now() + GUARD.forgetMs)
    await ends()
    expect(await mayChange()).toBe(true)
  })

  it("can still read, and is told which connections are closed to them", async () => {
    const other = await fresh(MAKER)
    const watching = await connect(other.note)
    const beside = await connect(other.note, person("2"))
    await ends()
    await ends()
    await pass(0)
    expect([watching.stopped, beside.stopped]).toEqual([["spent"], []])
    await expect(other.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
    await expect(other.note.stateVector(PERSON)).resolves.toHaveProperty("stateVector")
    await expect(other.note.read(PERSON, reading((doc) => words(doc)), yes)).resolves.toEqual({ result: "" })
    expect((await watching.page.send(other.note, type("no ")))[0]).toEqual({ refused: "spent" })
  })

  it("can read a note where the helper has to be given it again part way", async () => {
    const { id, note } = await fresh(MAKER)
    await ends()
    await ends()
    let once = true
    faults.dies = (message) => {
      if (message.kind !== "read" || message.note !== id || !once) return undefined
      once = false
      return { how: "killed" }
    }
    await expect(note.read(PERSON, reading((doc) => words(doc)), yes)).resolves.toEqual({ result: "" })
  })

  it("is an agent's chat, and neither its other chats nor whoever it works for", async () => {
    const chat: Author = { agent: "scribe", sessionId: "chat-1" }
    const another: Author = { agent: "scribe", sessionId: "chat-2" }
    await ends(chat)
    await ends(chat)
    expect([await mayChange(chat), await mayChange(another), await mayChange(PERSON)]).toEqual([false, true, true])
  })

  it("has nothing counted for a helper that ended at what they read", async () => {
    for (let i = 0; i < 3; i++) {
      const { id, note } = await fresh(MAKER)
      endsAt("sync", id)
      await note.diff(PERSON, yes)
      faults = {}
    }
    expect(await mayChange()).toBe(true)
  })

  it("has nothing counted for a helper that had no memory left before", async () => {
    for (let i = 0; i < 3; i++) {
      const { note } = await fresh(MAKER)
      const { page, listener } = await connect(note)
      faults.holds = () => HEAP_HIGH + 1
      await page.send(note, type("before "))
      faults.holds = undefined
      // Once: sent again to the helper that follows, which starts empty, it is taken.
      let once = true
      faults.dies = (message) => {
        if (message.kind !== "apply" || !once) return undefined
        once = false
        return { how: "memory" }
      }
      const [update] = page.make(type("x"))
      expect(await note.apply(update, PERSON, { from: listener })).toHaveProperty("seq")
      faults = {}
    }
    expect(await mayChange()).toBe(true)
  })
})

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

  it("does not shut a reader of a slow note out of it, or of their other notes", async () => {
    const bad = await fresh()
    const good = await fresh()
    const typist = await connect(bad.note, person("2"))
    const reader = await connect(bad.note)
    slow(bad.id)
    for (let i = 0; i < 6; i++) await typist.page.send(bad.note, type("x"))
    expect([typist.stopped, reader.stopped]).toEqual([["spent"], []])
    await expect(bad.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
    await expect(good.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("closes the connections to a note that what nobody is charged for takes past it", async () => {
    const { id, note } = await fresh()
    const other = await fresh()
    const { page, stopped } = await connect(note)
    faults.takes = (message) =>
      message.note !== id ? 0 : message.kind === "load" ? GUARD.budgetMs / 2 : GUARD.budgetMs / 5
    for (let i = 0; i < 3; i++) await page.send(note, type("x"))
    expect(stopped).toEqual([])
    // A helper that ends by itself: loading the note into the next is nobody's doing.
    started.at(-1)!.end("crash")
    await pass(0)
    await note.stateVector(PERSON)
    expect(stopped).toEqual(["spent"])
    await expect(other.note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("does not charge whoever comes next for loading again what another's update made needed", async () => {
    const { id, note } = await fresh()
    const victim = person("victim")
    const { page, stopped } = await connect(note, victim)
    faults.takes = (message) => (message.note === id && message.kind === "load" ? GUARD.budgetMs / 4 : 0)
    const loads: string[] = []
    faults.sees = (message) => void (message.kind === "load" && loads.push(message.note))
    for (let i = 0; i < 4; i++) {
      // Refused before anything was applied, then only once it was.
      const junk = await connect(note, person("sender"))
      expect(await note.apply(Uint8Array.of(9, 9, 9), person("sender"), { from: junk.listener }))
        .toEqual({ refused: "unreadable" })
      const bad = await connect(note, person("sender"))
      const [update] = bad.page.make((doc) => addParagraph(doc, "not an id!", "words"))
      await note.apply(update, person("sender"), { from: bad.listener })
      await page.send(note, type("v"))
    }
    expect(stopped).toEqual([])
    // One for each update refused once it was in, and none for the junk.
    expect(loads.length).toBeLessThanOrEqual(4)
    await expect(note.diff(victim, yes)).resolves.toHaveProperty("update")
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

  it("leaves ten people typing in one note for a minute well inside it", async () => {
    const { note } = await fresh()
    const people = Array.from({ length: 10 }, (_, i) => person(String(i)))
    const connections = await Promise.all(people.map((by) => connect(note, by)))
    // Each message stands for a second of typing, eight key presses at about what one costs in a note of a thousand
    // paragraphs: nearly forty seconds of the minute in all.
    faults.takes = (message) => (message.kind === "apply" ? 8 * 8 : 0)
    for (let second = 0; second < 60; second++) {
      const answers = await Promise.all(connections.map(({ page }) => page.send(note, type("a"))))
      expect(answers.every(([answer]) => "seq" in answer)).toBe(true)
      await pass(1_000)
    }
    expect(connections.flatMap(({ stopped }) => stopped)).toEqual([])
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

  it.each([
    ["answers in a moment", 1_000, true],
    ["is held for long", 25_000, false],
  ])("is done in good time, with all that was told as saved, where the helper %s", async (_, lasts, answered) => {
    const { id, note } = await fresh()
    const other = await fresh(person("2"))
    const { page, listener } = await connect(note)
    await page.send(note, type("kept "))
    faults.lasts = (message) => (message.kind === "apply" ? lasts : 0)
    const [update] = page.make(type("late "))
    const sent = note.apply(update, PERSON, { from: listener })
    const saving = other.note.write(person("2"), writing((doc) => ({ result: void type("agent ")(doc) })), yes)
    await pass(10)
    const helpers = started.length
    let done = false
    const closing = live.close().then(() => void (done = true))
    await pass(2_000)
    expect(done).toBe(true)
    await closing
    // None was started for what was still waiting its turn.
    expect(started).toHaveLength(helpers)
    expect(await sent).toMatchObject(answered ? { seq: expect.any(Number) } : { refused: "busy" })
    expect(await saving).toMatchObject(answered ? { seq: expect.any(Number) } : { refused: "busy" })
    expect(words(onDisk(db, id))).toBe(answered ? "late kept " : "kept ")
    expect(words(onDisk(db, other.id))).toBe(answered ? "agent " : "")
    // The stop is over, and the same live notes can be asked again.
    await expect(live.open(other.id).diff(person("2"), yes)).resolves.toHaveProperty("update")
    await live.close()

    // The page sends again what it was never told of, and it stands once.
    faults = {}
    live = testNotes(db, {}, started)
    expect(await live.open(id).apply(update, PERSON)).toHaveProperty("seq")
    await pass(1_000)
    expect(words(onDisk(db, id))).toBe("late kept ")
  })
})

describe("which ends are the doing of what was asked", () => {
  it.each([
    ["has taken all its processor time", "cpu", false, "large"],
    ["has run out of memory that was not nearly full before", "memory", false, "large"],
    ["has run out of a heap that others had filled", "memory", true, "busy"],
    ["was ended for not answering in time", "slow", false, "busy"],
    ["was stopped from outside", "killed", false, "busy"],
  ] as const)("where the helper %s, answers an update, a save and an undo accordingly", async (_, how, full, why) => {
    /** A note of its own for each, so that none closes, and whether its heap is to read as filled. */
    const ending = async (kind: ToHelper["kind"]): Promise<LiveNote> => {
      const { id, note } = await fresh(person("maker"))
      await note.write(person("maker"), writing((doc) => ({ result: void type("words ")(doc) })), yes)
      await pass(61_000)
      faults.holds = () => (full ? HEAP_HIGH + 1 : 0)
      await diff(note)
      endsAt(kind, id, how)
      return note
    }

    const updated = await ending("apply")
    const { page, listener } = await connect(updated, person("a"))
    const [update] = page.make(type("x"))
    expect(await updated.apply(update, person("a"), { from: listener })).toEqual({ refused: why })
    faults = {}

    const saved = await ending("save")
    expect(await saved.write(person("b"), writing((doc) => ({ result: void type("y")(doc) })), yes))
      .toEqual({ refused: why })
    faults = {}

    const undone = await ending("undo")
    const since = new Date(0).toISOString()
    const [change] = undone.changes(yes, since)!
    expect(await undone.undo(change.id, person("c"), yes, since)).toMatchObject({ refused: why })
    faults = {}

    const restored = await ending("restore")
    const [version] = restored.versions(yes, since)!
    expect(await restored.restore(version.id, person("d"), yes, since)).toEqual({ refused: why })
  })
})

describe("somebody who stays inside every minute", () => {
  it("is held to what ten minutes allow as well, and can still read", async () => {
    const { note } = await fresh(person("maker"))
    // Each is well inside a minute's time, and they come more than a minute apart.
    faults.takes = (message) => (message.kind === "save" ? GUARD.longBudgetMs / 8 : 0)
    const change = async (by: Author = PERSON) => note.write(by, writing((doc) => ({ result: void type("y ")(doc) })), yes)
    for (let i = 0; i < 9; i++) {
      expect(await change()).toHaveProperty("seq")
      await pass(61_000)
    }
    expect(await change()).toEqual({ refused: "spent" })
    await expect(note.diff(PERSON, yes)).resolves.toHaveProperty("update")
    expect(await change(person("2"))).toHaveProperty("seq")
    await pass(GUARD.longWindowMs)
    expect(await change()).toHaveProperty("seq")
  })

  it("can make the largest change, undo it and redo it", async () => {
    const { note } = await fresh(person("maker"))
    // Each takes all that one message may, and what closes its record a quarter of that.
    faults.takes = (message) =>
      message.kind === "close" ? CPU_ALLOWANCE_MS / 4 : ["save", "undo"].includes(message.kind) ? CPU_ALLOWANCE_MS : 0
    const since = new Date(0).toISOString()
    await note.write(PERSON, writing((doc) => ({ result: void type("large ")(doc) })), yes, "made")
    await pass(61_000)
    const [made] = note.changes(yes, since)!.filter((change) => change.by === "user:1")
    const undone = (await note.undo(made.id, PERSON, yes, since)) as { changeId: string }
    await pass(61_000)
    expect(await note.undo(undone.changeId, PERSON, yes, since)).toHaveProperty("changeId")
    await pass(61_000)
    faults.takes = () => 0
    expect(await note.write(PERSON, writing((doc) => ({ result: void type("y ")(doc) })), yes)).toHaveProperty("seq")
  })

  it("is nowhere near it from typing for ten minutes with several notes open", () => {
    const guard = new Guard(() => {})
    const typist = "user:typist"
    // A key every fifth of a second, at about three times what one takes the helper.
    for (let key = 0; key < GUARD.longWindowMs / 200; key++) {
      expect(guard.time(typist, `note ${key % 3}`, 10)).toEqual({ person: false, note: false })
      vi.setSystemTime(Date.now() + 200)
    }
    expect(guard.isTurnedAway(typist, "note 0")).toBe(false)
  })
})

describe("what may refuse", () => {
  it("keeps the text of a note from whoever may no longer read it", async () => {
    const { note } = await fresh()
    await expect(note.diff(PERSON, () => false)).resolves.toEqual({ refused: "denied" })
    await expect(note.read(PERSON, reading((doc) => words(doc)), () => false)).resolves.toEqual({ refused: "denied" })
  })

  it("counts a helper that runs out of memory already high against nobody", async () => {
    const all = [await fresh(), await fresh(), await fresh(), await fresh()]
    const pages = await Promise.all(all.map(({ note }) => connect(note)))
    faults.holds = () => HEAP_HIGH + 1
    for (const [i, { id, note }] of all.entries()) {
      await diff(note)
      endsAt("apply", id, "memory")
      await pages[i].page.send(note, type("x"))
      faults.dies = undefined
    }
    expect(pages.flatMap(({ stopped }) => stopped)).toEqual([])
  })

  it("does not count against a person a helper that was ended for not answering", async () => {
    const all = [await fresh(), await fresh(), await fresh(), await fresh()]
    for (const { id, note } of all) {
      const { page } = await connect(note)
      endsAt("apply", id, "slow")
      expect(await page.send(note, type("x"))).toEqual([{ refused: "busy" }])
      faults.dies = undefined
    }
    await expect(all[0].note.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })

  it("takes nothing that adds to a note that takes long to load, from a page or from code", async () => {
    const { id, note } = await fresh()
    await live.close()
    live = testNotes(db, { takes: (message) => (message.kind === "load" ? 4_100 : 0) }, started)
    const again = live.open(id)
    const { page } = await connect(again)
    expect(await page.send(again, type("more "))).toEqual([{ refused: "large" }])
    await expect(again.write(PERSON, writing((doc) => ({ result: void type("more ")(doc) })), yes))
      .resolves.toEqual({ refused: "large" })
    expect(note.id).toBe(id)
  })

  it("loads a large note again once it is quiet, to see how long that takes", async () => {
    // What it costs to take that much in, and to record it, is not what is looked at here.
    await live.close()
    live = testNotes(db, { afterUpdate: undefined, takes: () => 0, sees: (message) => faults.sees?.(message) }, started)
    const { note } = await fresh()
    const { page } = await connect(note)
    await page.send(note, (doc) => addParagraph(doc, "long", "w".repeat(1_100_000)))
    const seen: string[] = []
    faults.sees = (message) => void seen.push(message.kind)
    await pass(31_000)
    expect(seen).toContain("load")
  })

  it("asks for the words with a load where the index is behind", async () => {
    const { id } = await fresh()
    await live.close()
    live = testNotes(db, { sees: (message) => faults.sees?.(message) }, started)
    db.prepare("UPDATE human_notes SET words_behind = 1 WHERE id = ?").run(id)
    const asked: boolean[] = []
    faults.sees = (message) => void (message.kind === "load" && asked.push(message.words))
    await diff(live.open(id))
    expect(asked).toEqual([true])
  })

  it("counts the writers one person brings a note over all their connections", async () => {
    const { note } = await fresh()
    faults.takes = () => 0
    const answers = []
    for (let i = 0; i <= GUARD.writers; i++) {
      const { page } = await connect(note)
      answers.push((await page.send(note, type("x")))[0])
    }
    expect(answers.filter((answer) => "seq" in answer)).toHaveLength(GUARD.writers)
    const other = await connect(note, person("2"))
    expect((await other.page.send(note, type("y")))[0]).toHaveProperty("seq")
  })
})

describe("what one person's open notes may take", () => {
  it.each([["after they listen, as a page does"], ["before they listen"]])("is limited when asked %s", async (order) => {
    faults.takes = () => 0
    const ids: string[] = []
    for (let i = 0; i < 10; i++) {
      const { id, note } = await fresh()
      const { page } = await connect(note, person("maker"))
      await page.send(note, (doc) => void (doc.getMap("blocks").get("first") as Y.Map<unknown>)
        .set("prop:big", "x".repeat(7_000_000)))
      ids.push(id)
      note.release()
    }
    await pass(GUARD.windowMs * 2)
    const by = person(order)
    const held = ids.map((id) => live.open(id))
    const given: string[] = []
    for (const note of held) {
      if (order.startsWith("after")) note.listen({}, by)
      const answer = await note.diff(by, yes)
      given.push("refused" in answer ? answer.refused : "given")
      if (!order.startsWith("after")) note.listen({}, by)
    }
    expect(given).toEqual([...Array.from({ length: 9 }, () => "given"), "spent"])
    // What they hold already can be asked for again, and a note let go of makes room.
    await expect(held[0].diff(by, yes)).resolves.toHaveProperty("update")
    held[0].release()
    await expect(held[9].diff(by, yes)).resolves.toHaveProperty("update")
  }, 60_000)
})

describe("an update that waits", () => {
  it("is not held for a connection that closed while the helper was asked about it", async () => {
    const { id, note } = await fresh()
    const maker = await connect(note, person("2"))
    const [dependency] = maker.page.make(type("first "))
    const [needs] = maker.page.make((doc) => textOf(doc, "first").insert(6, "later "))
    const applied: unknown[] = []
    const listener: Listener = {}
    const off = note.listen(listener, person("2"))
    const asked = note.apply(needs, person("2"), { from: listener, applied: (result) => applied.push(result) })
    off()
    expect(await asked).toEqual({ waiting: true })
    const other = await connect(note)
    await note.apply(dependency, PERSON, { from: other.listener })
    await pass(500)
    expect([applied, words(onDisk(db, id))]).toEqual([[], "first "])
  })
})

describe("a helper that cannot start", () => {
  it("leaves every note to be opened once it can", async () => {
    const [a, b] = [await fresh(), await fresh()]
    await live.close()
    let can = false
    const start = inProcess({}, started)
    live = createLiveNotes(db, {
      helper: () => {
        const helper = start() as Running
        if (!can) helper.end("crash")
        return helper
      },
    })
    const [first, second] = [live.open(a.id), live.open(b.id)]
    await expect(first.diff(PERSON, yes)).resolves.toEqual({ refused: "busy" })
    await expect(second.diff(PERSON, yes)).resolves.toEqual({ refused: "busy" })
    can = true
    await expect(first.diff(PERSON, yes)).resolves.toHaveProperty("update")
    await expect(second.diff(PERSON, yes)).resolves.toHaveProperty("update")
  })
})

describe("data that cannot be sent to the helper", () => {
  it("is refused, and leaves the helper running", async () => {
    const { note } = await fresh()
    const helpers = started.length
    await expect(note.read(PERSON, { name: "copy", data: () => 1 }, yes)).resolves.toEqual({ refused: "busy" })
    await pass(CPU_ALLOWANCE_MS * 4)
    await expect(note.diff(PERSON, yes)).resolves.toHaveProperty("update")
    expect(started).toHaveLength(helpers)
  })
})

describe("a helper that says its heap is high for a while", () => {
  it("is not told to drop more for every answer", async () => {
    const all = []
    for (let i = 0; i < 12; i++) {
      const one = await fresh()
      await diff(one.note)
      all.push(one)
    }
    const { page } = await connect(all[11].note)
    let drops = 0
    faults.sees = (message) => void (message.kind === "drop" && drops++)
    faults.holds = () => HEAP_HIGH + 1
    for (let i = 0; i < 10; i++) await page.send(all[11].note, type("x"))
    await pass(0)
    expect(drops).toBe(3)
  })
})

describe("a repair that fails once", () => {
  it.each([["the database"], ["the helper"]])("is tried again, where it was %s", async (what) => {
    const { id, note } = await fresh()
    const { page } = await connect(note)
    const prepare = db.prepare.bind(db)
    let broken = false
    let once = true
    const spy = vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
      if (broken && source.startsWith("INSERT INTO human_note_updates")) {
        broken = false
        throw new Error("database is busy")
      }
      return prepare(source)
    }) as typeof db.prepare)
    faults.sees = (message) => void (broken ||= message.kind === "repair" && what === "the database" && once && !(once = false))
    faults.dies = (message) => {
      if (what !== "the helper" || message.kind !== "repair" || !once) return undefined
      once = false
      return { how: "crash" }
    }
    // One paragraph listed under the page as well as in its card.
    await page.send(note, (doc) => void children(doc, "page").push(["first"]))
    await pass(40_000)
    spy.mockRestore()
    const stored = onDisk(db, id)
    const listed = [...children(stored, "page").toArray(), ...children(stored, "note").toArray()]
    expect(listed.filter((child) => child === "first")).toHaveLength(1)
  })
})

describe("a repair that keeps failing", () => {
  it("is left after two that ended the helper", async () => {
    const { id, note } = await fresh()
    const { page } = await connect(note)
    let repairs = 0
    faults.dies = (message) => (message.kind === "repair" && ++repairs ? { how: "crash" } : undefined)
    await page.send(note, (doc) => void children(doc, "page").push(["first"]))
    await pass(120_000)
    expect([repairs, children(onDisk(db, id), "page").toArray().includes("first")]).toEqual([2, true])
  })

  it("is tried again, not often, for as long as the database will not take it", async () => {
    const { id, note } = await fresh()
    const { page } = await connect(note)
    let repairs = 0
    faults.sees = (message) => void (message.kind === "repair" && repairs++)
    await page.send(note, (doc) => void children(doc, "page").push(["first"]))
    await pass(250)
    const prepare = db.prepare.bind(db)
    const spy = vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
      if (source.startsWith("INSERT INTO human_note_updates")) throw new Error("database or disk is full")
      return prepare(source)
    }) as typeof db.prepare)
    await pass(100_000)
    expect(repairs).toBeGreaterThan(2)
    expect(repairs).toBeLessThanOrEqual(4)
    spy.mockRestore()
    await pass(40_000)
    const stored = onDisk(db, id)
    const listed = [...children(stored, "page").toArray(), ...children(stored, "note").toArray()]
    expect(listed.filter((child) => child === "first")).toHaveLength(1)
    await expect(note.write(PERSON, writing((doc) => ({ result: void type("saved ")(doc) })), yes))
      .resolves.toHaveProperty("seq")
  })
})

describe("late words that cannot be committed, nor the note loaded again", () => {
  it("are never told as saved", async () => {
    let write = false
    await live.close()
    live = testNotes(db, {
      afterUpdate: () => write ? {
        writes: [{ by: PERSON, write: (doc) => {
          textOf(doc, "first").insert(0, "moved ")
          return { copies: [], replaced: [] }
        } }],
        unplaced: [],
      } : undefined,
    }, started)
    const { id, note } = await fresh()
    const { page, listener } = await connect(note)
    const saved: Uint8Array[] = []
    listener.saved = (_, stateVector) => void saved.push(stateVector)
    await page.send(note, type("typed"))
    await pass(2_000)
    const [again] = page.make(type("more "))
    const prepare = db.prepare.bind(db)
    let broken = false
    const reads = vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
      if (broken && source.startsWith("SELECT state FROM human_note_docs")) throw new Error("disk I/O error")
      return prepare(source)
    }) as typeof db.prepare)
    vi.spyOn(db, "transaction").mockImplementationOnce(() => {
      broken = true
      throw new Error("disk I/O error")
    })
    write = true
    await note.apply(again, PERSON, { from: listener })
    write = false
    await pass(1_500)
    const told = saved.length
    reads.mockRestore()
    await diff(note)
    await pass(2_000)
    const stored = Y.decodeStateVector(Y.encodeStateVector(onDisk(db, id)))
    for (const vector of saved) {
      for (const [client, clock] of Y.decodeStateVector(vector)) expect(clock).toBeLessThanOrEqual(stored.get(client) ?? 0)
    }
    // Once the note is loaded again, what is saved is told afresh.
    expect(saved.length).toBeGreaterThan(told)
    expect(saved.at(-1)).toEqual(Y.encodeStateVector(onDisk(db, id)))
  })
})
