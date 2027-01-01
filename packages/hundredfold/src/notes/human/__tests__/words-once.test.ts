/**
 * Two people change one paragraph without having seen each other. Nothing the gateway does for the words that are late
 * puts one in the note twice or loses one, and nobody is told that a word is missing which the note has.
 *
 * Blocks are placed as the editor places them: what a split or a change of kind makes stands directly after its block.
 *
 * HUNDREDFOLD_NOTES_WORDS_ROUNDS sets how many random rounds there are of each kind (2000 for the long run),
 * HUNDREDFOLD_NOTES_WORDS_SEED where they start.
 */
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { FROM_THE_START } from "../access.js"
import { FORWARD_LIMITS } from "../forward-places.js"
import { Reported } from "../live-reported.js"
import type { Author, LiveNote, LiveNotes, Unplaced } from "../live-types.js"
import { testNotes, writing } from "./in-process.js"
import { addNoteRow, blocks, diff, loaded, Page, stateVector, textOf, writeStart, yes } from "./live-world.js"
import { faultsOf, playRound, put, takeAway, type Mode } from "./two-typists.js"

const ANN: Author = { person: "user:ann" }
const BEN: Author = { person: "user:ben" }

let db: ReturnType<typeof initDb>
let live: LiveNotes
beforeAll(() => {
  db = initDb()
  live = testNotes(db)
})
afterAll(async () => {
  await live.close()
  __closeDbForTest()
})

interface Two {
  id: string
  note: LiveNote
  ann: Page
  ben: Page
}

/** A note with the paragraphs `one` and `two`, open on a page of Ann's and one of Ben's. */
async function open(one = "one ", two = "two"): Promise<Two> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(ANN, writing((doc) => {
    writeStart(doc)
    doc.transact(() => {
      takeAway(doc, "first")
      put(doc, "one", one)
      put(doc, "two", two, "one")
    })
    return { result: undefined }
  }), yes, "made")
  return { id, note, ann: await Page.open(note, ANN), ben: await Page.open(note, BEN) }
}

type Edit = (doc: Y.Doc) => void

const type = (id: string, at: number, words: string): Edit => (doc) => textOf(doc, id).insert(at, words)

const split = (id: string, at: number, made: string): Edit => (doc) => doc.transact(() => {
  const text = textOf(doc, id)
  put(doc, made, text.toString().slice(at), id)
  text.delete(at, text.length - at)
})

const join = (id: string, into: string): Edit => (doc) => doc.transact(() => {
  textOf(doc, into).insert(textOf(doc, into).length, textOf(doc, id).toString())
  takeAway(doc, id)
})

const turn = (id: string, made: string): Edit => (doc) => doc.transact(() => {
  put(doc, made, textOf(doc, id).toString(), id, ["affine:list", "bulleted"])
  takeAway(doc, id)
})

const remove = (id: string): Edit => (doc) => doc.transact(() => takeAway(doc, id))

/** What each paragraph of the note says, in order. */
async function said(note: LiveNote): Promise<string[]> {
  const doc = await loaded(note)
  const children = blocks(doc).get("note")!.get("sys:children") as Y.Array<string>
  return children.toArray().map((id) => `${id}: ${textOf(doc, id).toString()}`)
}

const offered = (note: LiveNote, by: Author): string[] => note.unplaced(by, yes, FROM_THE_START)!.map((one) => one.text)

/** The page connects again: all it made goes once more, and then whatever the gateway lacks by the page's reckoning. */
async function resend(note: LiveNote, page: Page, made: Uint8Array[]): Promise<void> {
  for (const update of made) await note.apply(update, page.by, { oneAction: true, from: page.connection })
  await note.apply(Y.encodeStateAsUpdate(page.doc, await stateVector(note)), page.by, { oneAction: false, from: page.connection })
}

async function sendAll(note: LiveNote, page: Page, made: Uint8Array[]): Promise<void> {
  for (const update of made) await note.apply(update, page.by, { oneAction: true, from: page.connection })
}

describe("words the typist moves as well", () => {
  it("are not written again where somebody else's change of kind has carried them already", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    // Ann has seen neither: her join writes the second's words into a block that has gone.
    const made = ann.make(join("two", "one"))
    await sendAll(note, ann, made)
    expect(await said(note)).toEqual(["list-one: one ", "list-two: two"])
    await resend(note, ann, made)
    expect(await said(note)).toEqual(["list-one: one ", "list-two: two"])
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })

  it("are in the note once where they were carried on first and the typist's split keeps them", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("two", "list-two"))
    const made = [...ann.make(type("two", 3, " more")), ...ann.make(split("two", 3, "new"))]
    await sendAll(note, ann, made.slice(0, 1))
    expect(await said(note)).toEqual(["one: one ", "list-two: two more"])
    await sendAll(note, ann, made.slice(1))
    expect((await said(note)).sort()).toEqual(["list-two: two", "new:  more", "one: one "])
    await resend(note, ann, made)
    expect((await said(note)).sort()).toEqual(["list-two: two", "new:  more", "one: one "])
    note.release()
  })

  it("are written once where both their typing and their move go into blocks that have gone", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    const made = [...ann.make(type("two", 3, " more")), ...ann.make(join("two", "one"))]
    await sendAll(note, ann, made)
    expect(await said(note)).toEqual(["list-one: one ", "list-two: two more"])
    await resend(note, ann, made)
    expect(await said(note)).toEqual(["list-one: one ", "list-two: two more"])
    note.release()
  })

  it("keep what was typed since where only some of them had been carried", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    await sendAll(note, ann, [...ann.make(join("two", "one")), ...ann.make(type("one", 7, "!")), ...ann.make(type("one", 4, ">"))])
    expect((await said(note)).join()).toBe("list-one: one >,list-two: two!")
    note.release()
  })

  it("are found where somebody's block has come between the two that were joined", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, (doc) => put(doc, "between", "", "one"))
    await ann.send(note, join("two", "one"))
    // Ben has not seen the join, and types on in the second.
    await ben.send(note, type("two", 3, "!"))
    expect(await said(note)).toEqual(["one: one two!", "between: "])
    expect(offered(note, BEN)).toEqual([])
    note.release()
  })

  it("are kept, if twice, where there is more to look up than one update may have", async () => {
    const allowed = FORWARD_LIMITS.lookUps
    try {
      for (let lookUps = 0; lookUps < 60; lookUps += 5) {
        const { note, ann, ben } = await open()
        await ben.send(note, turn("one", "list-one"))
        await ben.send(note, turn("two", "list-two"))
        FORWARD_LIMITS.lookUps = lookUps
        await ann.send(note, join("two", "one"))
        const all = [...(await said(note)), ...offered(note, ANN)].join()
        for (const words of ["one: one ", "two: two"]) expect(all, `with ${lookUps}`).toContain(words)
        note.release()
      }
    } finally {
      FORWARD_LIMITS.lookUps = allowed
    }
  })

  it.each([["", false], [", the gateway having started again since", true]])(
    "come back once when the typist undoes the join%s",
    async (_, restarted) => {
      const { id, note, ann, ben } = await open()
      const history = new Y.UndoManager(blocks(ann.doc), { captureTimeout: 0, trackedOrigins: new Set([null]) })
      const joined = ann.make(join("two", "one"))
      await ben.send(note, turn("one", "list-one"))
      await sendAll(note, ann, joined)
      expect(await said(note)).toEqual(["list-one: one two"])
      // The block they were joined to has gone from her page too by then, so that the undo has nothing to take out.
      ann.receive(await diff(note, Y.encodeStateVector(ann.doc)))
      let now = note
      if (restarted) {
        note.release()
        await live.close()
        live = testNotes(db)
        now = live.open(id)
      }
      await sendAll(now, ann, ann.make(() => void history.undo()))
      expect(await said(now)).toEqual(["list-one: one ", "two: two"])
      now.release()
    },
  )
})

describe("words reported as put nowhere", () => {
  /** Ben removes the second paragraph, in which Ann has typed what he has not seen. */
  async function reported(): Promise<Two> {
    const two = await open()
    await two.ann.send(two.note, type("two", 3, " more"))
    await two.ben.send(two.note, remove("two"))
    expect(offered(two.note, ANN)).toEqual([" more"])
    expect(offered(two.note, BEN)).toEqual([])
    return two
  }

  const removal = (note: LiveNote): string =>
    note.changes(yes, FROM_THE_START)!.filter(({ by }) => by === "user:ben").at(-1)!.id

  it("are no longer offered once an undo has brought them back", async () => {
    const { note } = await reported()
    expect(await note.undo(removal(note), BEN, yes, FROM_THE_START)).toMatchObject({ changeId: expect.any(String) as string })
    expect(await said(note)).toEqual(["one: one ", "two: two more"])
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })

  it("are no longer offered either where the gateway has started again since", async () => {
    const { id, note } = await reported()
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    expect(offered(again, ANN)).toEqual([" more"])
    await again.undo(removal(again), BEN, yes, FROM_THE_START)
    expect(await said(again)).toEqual(["one: one ", "two: two more"])
    expect(offered(again, ANN)).toEqual([])
    again.release()
  })

  it("are no longer offered once their typist's own split puts them in the note", async () => {
    const { note, ann } = await reported()
    await ann.send(note, split("two", 3, "new"))
    expect(await said(note)).toEqual(["one: one ", "new:  more"])
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })

  it("are no longer offered where it was the gateway's copy of them that went, and their typist's split has them", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("two", "list-two"))
    await ann.send(note, type("two", 3, " more"))
    await ben.send(note, remove("list-two"))
    expect(offered(note, ANN)).toEqual([" more"])
    await ann.send(note, split("two", 3, "new"))
    expect(await said(note)).toEqual(["one: one ", "new:  more"])
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })

  it("stay whoever's they were while some of them are found", () => {
    const reports = new Reported()
    reports.add([{ id: "r", by: ANN, block: null, text: "abcd", units: [[7, 0, 4]] }], (by) => (by as { person: string }).person)
    expect(reports.retract("user:ben", [], [[7, 0, 2]])).toEqual([{ id: "r", text: "cd", units: [[7, 2, 2]] }])
    expect(reports.retract("user:ben", [[7, 2, 2]])).toEqual([])
    expect(reports.retract("user:ann", [[7, 2, 2]])).toEqual([{ id: "r", text: "", units: [] }])
  })

  it("stay as long as the note does not have them, whatever else is done", async () => {
    const { note, ann, ben } = await reported()
    await ann.send(note, type("one", 4, "more"))
    await ben.send(note, type("one", 0, "more "))
    await ben.send(note, turn("one", "list-one"))
    await resend(note, ann, [])
    await resend(note, ben, [])
    expect(offered(note, ANN)).toEqual([" more"])
    note.release()
  })

  it("stay where the gateway was not told which characters they are", async () => {
    const { id, note } = await reported()
    note.release()
    await live.close()
    db.prepare("UPDATE human_note_unplaced SET units = '[]' WHERE note_id = ?").run(id)
    live = testNotes(db)
    const again = live.open(id)
    await again.undo(removal(again), BEN, yes, FROM_THE_START)
    expect(offered(again, ANN)).toEqual([" more"])
    again.release()
  })

  it("are handed out as what they say, and never with the characters' ids", async () => {
    const { note } = await reported()
    expect(note.unplaced(ANN, yes, FROM_THE_START)!.map((one) => Object.keys(one).sort())).toEqual([["at", "block", "id", "text"]])
    note.release()
  })

  it("go to who typed them, though the gateway had written them again before they were taken out", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("two", "list-two"))
    await ann.send(note, type("two", 3, " more"))
    expect(await said(note)).toEqual(["one: one ", "list-two: two more"])
    await ben.send(note, remove("list-two"))
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[" more"], []])
    note.release()
  })
})

/** What a page says it took out is its own word. One that says what is not so gets nowhere with it. */
describe("a page that says falsely what one action moved", () => {
  /** One action that names `ids` as deleted and writes `words` at the start of the first paragraph. */
  const claim = (page: Page, ids: [client: number, clock: number, length: number][], words: string): Uint8Array => {
    const [written] = page.make(type("one", 0, words))
    const { structs } = Y.decodeUpdate(written)
    const fresh = new Y.Doc()
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(page.doc))
    // The list of deletions stands at the end, and is empty: a count of nought.
    expect([structs.length, written.at(-1)]).toEqual([1, 0])
    const list: number[] = []
    const number = (value: number): void => {
      for (; value > 127; value = Math.floor(value / 128)) list.push((value % 128) | 128)
      list.push(value)
    }
    number(ids.length)
    for (const [client, clock, length] of ids) [client, 1, clock, length].forEach(number)
    return Uint8Array.from([...written.slice(0, -1), ...list])
  }

  const send = (note: LiveNote, page: Page, update: Uint8Array) =>
    note.apply(update, page.by, { oneAction: true, from: page.connection })

  it("does not have another's report taken back", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, remove("two"))
    const clock = Y.getState(ann.doc.store, ann.doc.clientID)
    await ann.send(note, type("two", 3, "XY"))
    expect(offered(note, ANN)).toEqual(["XY"])
    await send(note, ben, claim(ben, [[ann.doc.clientID, clock, 2]], "XY"))
    expect(offered(note, ANN)).toEqual(["XY"])
    expect(offered(note, BEN)).toEqual([])
    note.release()
  })

  it("does not have another's late words left out, now or later", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("two", "list-two"))
    const clock = Y.getState(ann.doc.store, ann.doc.clientID)
    const late = [...ann.make(type("two", 3, "XY")), ...ann.make(type("two", 5, "Z"))]
    await sendAll(note, ann, late.slice(0, 1))
    await send(note, ben, claim(ben, [[ann.doc.clientID, clock, 2]], "XY"))
    await sendAll(note, ann, late.slice(1))
    const all = (await said(note)).join()
    for (const word of ["X", "Y", "Z"]) expect(all).toContain(word)
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })

  it("learns nothing of words that were gone before it was let in", async () => {
    const { note, ann, ben } = await open("one ", "two secret")
    const client = [...ben.doc.store.clients].find(([, structs]) => structs.some((struct) => struct instanceof Y.Item && struct.content instanceof Y.ContentString && struct.content.str.includes("secret")))![0]
    const clock = textOf(ben.doc, "two")._start!.id.clock
    await ann.send(note, remove("two"))
    const since = new Date(Date.now() + 1).toISOString()
    const before = (await said(note)).join()
    // A right guess and a wrong one: the answers are alike.
    const told: Unplaced[] = []
    note.listen({ unplaced: (items) => void told.push(...items) }, BEN)
    const outcomes: string[] = []
    for (const guess of ["secret", "wrong!"]) {
      await send(note, ben, claim(ben, [[client, clock + 4, 6]], guess))
      outcomes.push((await said(note)).join().replace(guess, "GUESS"))
    }
    expect(outcomes[0]).toBe(before.replace("one: ", "one: GUESS"))
    expect(outcomes[1]).toBe(before.replace("one: ", "one: GUESSsecret"))
    expect(told).toEqual([])
    expect(note.unplaced(BEN, yes, since)).toEqual([])
    note.release()
  })
})

describe("random rounds of two people", () => {
  const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_WORDS_ROUNDS ?? 25)
  const FIRST = Number(process.env.HUNDREDFOLD_NOTES_WORDS_SEED ?? 1)

  it.each<Mode>(["alone", "turns", "types"])("leave every word in the note once: %s", { timeout: 3_600_000 }, async (mode) => {
    const wrong: string[] = []
    for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
      const outcome = await playRound(db, mode, seed, 60)
      const { twice, byPages, listed, lost } = faultsOf(outcome)
      // Two pages that each wrote a word again are not the gateway's doing, except where nobody else was there.
      const faults = { twice, listed, lost, ...(mode === "alone" && { byPages }) }
      for (const [what, keys] of Object.entries(faults)) if (keys.length) wrong.push(`seed ${seed}: ${what} ${keys.join("")}`)
    }
    expect(wrong).toEqual([])
  })
})
