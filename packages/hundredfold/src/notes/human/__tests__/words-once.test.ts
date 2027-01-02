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
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { FROM_THE_START } from "../access.js"
import { FORWARD_LIMITS } from "../forward-places.js"
import { TWICE_MS } from "../forward-offers.js"
import { Reported } from "../live-reported.js"
import { nameOf } from "../live-note.js"
import type { Author, LiveNote, LiveNotes, Placed, Unplaced } from "../live-types.js"
import { testNotes, writing } from "./in-process.js"
import { addNoteRow, blocks, diff, loaded, Page, stateVector, textOf, writeStart, yes } from "./live-world.js"
import { faultsOf, playRound, put, takeAway, wordsFrom, type Mode, type Words } from "./two-typists.js"

const ANN: Author = { person: "user:ann" }
const BEN: Author = { person: "user:ben" }
const CAM: Author = { person: "user:cam" }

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
async function open(one: string | Words = "one ", two: string | Words = "two"): Promise<Two> {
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
  put(doc, made, wordsFrom(text, at), id)
  text.delete(at, text.length - at)
})

const join = (id: string, into: string): Edit => (doc) => doc.transact(() => {
  textOf(doc, into).applyDelta([{ retain: textOf(doc, into).length }, ...wordsFrom(textOf(doc, id))])
  takeAway(doc, id)
})

const turn = (id: string, made: string): Edit => (doc) => doc.transact(() => {
  put(doc, made, wordsFrom(textOf(doc, id)), id, ["affine:list", "bulleted"])
  takeAway(doc, id)
})

const remove = (id: string): Edit => (doc) => doc.transact(() => takeAway(doc, id))

/** Takes `length` letters from `at` in one paragraph, and puts them into `into`. */
const drag = (id: string, at: number, length: number, into: string, to: number): Edit => (doc) => doc.transact(() => {
  const words = textOf(doc, id).toString().slice(at, at + length)
  textOf(doc, id).delete(at, length)
  textOf(doc, into).insert(to, words)
})

const replace = (id: string, at: number, length: number, words: string, bold: boolean): Edit => (doc) => doc.transact(() => {
  textOf(doc, id).delete(at, length)
  textOf(doc, id).insert(at, words, bold ? { bold: true } : {})
})

const erase = (id: string, at: number): Edit => (doc) => textOf(doc, id).delete(at, 1)

/** What each paragraph of the note says, in order, what is bold between asterisks. */
async function said(note: LiveNote): Promise<string[]> {
  const doc = await loaded(note)
  const children = blocks(doc).get("note")!.get("sys:children") as Y.Array<string>
  return children.toArray().filter((id) => blocks(doc).get(id)?.get("prop:text")).map((id) => {
    const words = wordsFrom(textOf(doc, id)).map(({ insert, attributes }) => (attributes?.bold ? `*${insert}*` : insert))
    return `${id}: ${words.join("")}`
  })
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

  it("are known through the bold among them", async () => {
    const { note, ann, ben } = await open("one ", [{ insert: "t" }, { insert: "w", attributes: { bold: true } }, { insert: "o" }])
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    await ann.send(note, join("two", "one"))
    expect(await said(note)).toEqual(["list-one: one ", "list-two: t*w*o"])
    note.release()
  })

  it("are known through bold letters that came late themselves", async () => {
    const { note, ann, ben } = await open()
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    const made = [
      ...ann.make((doc) => textOf(doc, "two").insert(1, "xy", { bold: true })),
      ...ann.make(type("two", 5, "!")), ...ann.make(join("two", "one")),
    ]
    await sendAll(note, ann, made)
    expect(await said(note)).toEqual(["list-one: one ", "list-two: t*xy*wo!"])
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

  it("are known again after the typist has undone a split, in a paragraph that has gone", async () => {
    const { note, ann, ben } = await open()
    const history = new Y.UndoManager(blocks(ann.doc), { captureTimeout: 0, trackedOrigins: new Set([null]) })
    // What she has not seen stands after the words she puts back.
    await ben.send(note, type("two", 3, "!"))
    await ben.send(note, turn("two", "list-two"))
    await sendAll(note, ann, [...ann.make(split("two", 1, "new")), ...ann.make(() => void history.undo())])
    expect((await said(note)).join()).toContain("list-two: two!")
    // Ben has heard of none of it, and splits what he has.
    await ben.send(note, split("list-two", 1, "late"))
    expect(await said(note)).toEqual(["one: one ", "list-two: t", "late: wo!"])
    note.release()
  })

  it("are known though their formatting had been taken off before their paragraph went", async () => {
    const { note, ann, ben } = await open("one ", [{ insert: "t" }, { insert: "w", attributes: { bold: true } }, { insert: "o" }])
    await ben.send(note, (doc) => textOf(doc, "two").format(1, 1, { bold: null }))
    await ben.send(note, turn("one", "list-one"))
    await ben.send(note, turn("two", "list-two"))
    await ann.send(note, join("two", "one"))
    expect(await said(note)).toEqual(["list-one: one ", "list-two: two"])
    note.release()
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

/** Where what the sender wrote is in the note, their taking the words out is carried on as it always was. */
describe("words somebody takes elsewhere after another has replaced them", () => {
  const first: [string, Edit][] = [
    ["turned", turn("two", "list-two")],
    ["joined", join("two", "one")],
  ]
  const then: [string, Edit, (word: string) => string[]][] = [
    ["split", split("two", 4, "late"), () => ["abcd", "efgh"]],
    ["split further left", split("two", 2, "late"), () => ["ab", "cdefgh"]],
    ["dragged to another paragraph", drag("two", 5, 3, "one", 2), () => ["fgh", "abcde"]],
  ]
  it.each(first.flatMap(([was, one]) => then.map(([is, two, parts]) => [was, is, one, two, parts] as const)))(
    "stand once: %s, then %s",
    async (_was, _is, one, two, parts) => {
      const { note, ann, ben } = await open("one ", "abcdefgh")
      await ann.send(note, one)
      await ben.send(note, two)
      const all = (await said(note)).map((line) => line.slice(line.indexOf(": ") + 2)).join(" ")
      for (const part of parts("")) expect(all).toContain(part)
      for (const letter of "abcdfgh") expect(all.split(letter).length - 1, `${letter} in ${all}`).toBe(1)
      expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
      note.release()
    },
  )

  it("stand once where they had been taken elsewhere within the paragraph", async () => {
    for (const at of [3, 6]) {
      const { note, ann, ben } = await open("- ", "abcdefgh")
      await ann.send(note, drag("two", 0, 3, "two", 5))
      // Split where it was, by somebody who has not seen that.
      await ben.send(note, split("two", at, "late"))
      const all = (await said(note)).join(" ").replaceAll(/[a-z]+: /g, "")
      for (const letter of "abcdefgh") expect(all.split(letter).length - 1, `${letter} in ${all}, split at ${at}`).toBe(1)
      note.release()
    }
  })

  it("go where they are erased by somebody who has not seen it", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, turn("two", "list-two"))
    await ben.send(note, (doc) => textOf(doc, "two").delete(4, 4))
    expect(await said(note)).toEqual(["one: one ", "list-two: abcd"])
    note.release()
  })

  it("are where a late move within the paragraph puts them", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, turn("two", "list-two"))
    await ben.send(note, drag("two", 0, 3, "two", 5))
    expect(await said(note)).toEqual(["one: one ", "list-two: defghabc"])
    note.release()
  })

  it.each([
    ["ending alike", "abcdefgh" as string | Words, 5, 3, "xfgh", "list-two: abcde*xfgh*"],
    ["in front of others", [{ insert: "ab" }, { insert: "cd", attributes: { bold: true } }, { insert: "efgh" }], 2, 3, "xe", "list-two: ab*xe*fgh"],
  ])("are not taken for a move where others replace them, %s", async (_, words, ...[at, length, by, now]) => {
    const { note, ann, ben } = await open("one ", words)
    await ann.send(note, turn("two", "list-two"))
    await ben.send(note, replace("two", at, length, by, true))
    expect(await said(note)).toEqual(["one: one ", now])
    note.release()
  })

  it.each<[string, string | Words]>([
    ["plain", "abcdefgh"], ["with bold in it", [{ insert: "ab" }, { insert: "cd", attributes: { bold: true } }, { insert: "efgh" }]],
  ])("lose the letter erased by somebody who was away all along, %s", async (_, words) => {
    const { note, ann, ben } = await open("one ", words)
    const cam = await Page.open(note, CAM)
    await ann.send(note, turn("one", "list-one"))
    await ann.send(note, turn("two", "list-two"))
    await ben.send(note, join("two", "one"))
    cam.make(erase("two", 5))
    await resend(note, cam, [])
    expect((await said(note)).map((line) => line.replaceAll("*", ""))).toEqual(["list-one: one ", "list-two: abcdegh"])
    // Those who have seen both, and name all that was ever deleted, erase nothing more.
    for (const page of [ann, ben, cam]) {
      page.receive(await diff(note, Y.encodeStateVector(page.doc)))
      await resend(note, page, [])
    }
    expect((await said(note)).map((line) => line.replaceAll("*", ""))).toEqual(["list-one: one ", "list-two: abcdegh"])
    note.release()
  })
})

/** Their answer names all that was ever deleted, and says nothing of their own. */
describe("a page that has seen everything and only connects again", () => {
  const edits = (who: string): [string, Edit][] => [
    ["splits at 2", split("two", 2, `${who}-two`)],
    ["splits at 5", split("two", 5, `${who}-two`)],
    ["turns it", turn("two", `${who}-list`)],
    ["joins it", join("two", "one")],
    ["drags out of it", drag("two", 5, 3, "one", 1)],
    ["drags within it", drag("two", 5, 3, "two", 1)],
    ["erases in it", (doc) => textOf(doc, "two").delete(3, 2)],
    ["types in it", type("two", 4, "XYZ")],
  ]

  it.each(edits("ann"))("changes nothing where one person %s, whatever another did unseen", async (_, one) => {
    for (const [what, two] of edits("ben")) {
      const { note, ann, ben } = await open("one ", "0123456789")
      const cam = await Page.open(note, CAM)
      await ann.send(note, one)
      await ben.send(note, two)
      const before = [await said(note), offered(note, ANN), offered(note, BEN)]
      for (const page of [cam, ann, ben]) {
        page.receive(await diff(note, Y.encodeStateVector(page.doc)))
        await resend(note, page, [])
        expect([await said(note), offered(note, ANN), offered(note, BEN)], `the other ${what}`).toEqual(before)
      }
      expect(offered(note, CAM)).toEqual([])
      note.release()
    }
  })

  const further = (who: string, on: string): Edit[] => [
    () => undefined, split("two", 1, `${who}-more`), on.startsWith("splits") ? split(`${who}-two`, 1, `${who}-more`) : erase("one", 1),
  ]
  const ways = edits("ann").filter(([what]) => !/joins|turns|out of|types/.test(what)).flatMap(([what, one]) =>
    further("ann", what).map((next, step) => [what, step, one, next] as const))

  it.each(ways)("changes nothing either, whenever it last heard of the note, where one person %s: %i", async (_, _step, one, next) => {
    for (const [what, two] of edits("ben")) for (const last of /joins|turns/.test(what) ? [() => undefined] : further("ben", what)) {
      const { note, ann, ben } = await open("one ", "0123456789")
      const heard = new Y.Doc()
      const past = [Y.encodeStateAsUpdate(ann.doc)]
      Y.applyUpdate(heard, past[0])
      note.listen({ changed: (update) => void (Y.applyUpdate(heard, update), past.push(Y.encodeStateAsUpdate(heard))) }, CAM)
      const made = [[ann, ann.make(one)], [ben, ben.make(two)], [ann, ann.make(next)], [ben, ben.make(last)]] as const
      for (const [page, updates] of made) await sendAll(note, page, updates)
      const before = [await said(note), offered(note, ANN), offered(note, BEN), []]
      for (const had of past.splice(0)) await note.apply(Y.diffUpdate(had, await stateVector(note)), CAM, { oneAction: false })
      expect([await said(note), offered(note, ANN), offered(note, BEN), offered(note, CAM)], `the other ${what}`).toEqual(before)
      note.release()
    }
  })

  it("has what it erased while it was away erased, and whoever typed it is offered it", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, split("two", 4, "new"))
    ben.make(erase("two", 5))
    await resend(note, ben, [])
    expect((await said(note)).sort()).toEqual(["new: egh", "one: one ", "two: abcd"])
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([["f"], []])
    note.release()
  })

  const typedBeside: Edit = (doc) => {
    type("one", 4, "X")(doc)
    drag("two", 6, 1, "one", 5)(doc)
    erase("two", 5)(doc)
  }
  const splitAfter: Edit = (doc) => {
    type("two", 6, "X")(doc)
    split("two", 5, "late")(doc)
  }
  const draggedOut: Edit = (doc) => {
    drag("two", 2, 3, "one", 4)(doc)
    erase("two", 2)(doc)
  }

  it.each([
    ["erased a letter beside one it put elsewhere", typedBeside, split("two", 4, "new"), ["fg"]],
    ["typed within what it then split off", splitAfter, split("two", 4, "new"), []],
    ["typed within what it then split off, of a list now", splitAfter, turn("two", "list"), []],
    ["erased a letter beside some it put elsewhere", draggedOut, split("two", 4, "new"), ["ef"]],
    ["erased a letter beside some it put elsewhere, of a list now", draggedOut, turn("two", "list"), ["f"]],
  ])("has offered what it erased, and nothing that it brings again itself, where it %s", async (_, mine, others, told) => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, others)
    ben.make(mine)
    await resend(note, ben, [])
    const all = (await said(note)).map((line) => line.split(": ")[1]).join("")
    // Nothing is lost. A letter that was moved alone can be offered too, with an erased one beside it.
    for (const letter of "abcdefgh") expect(all.includes(letter) || told.join("").includes(letter), letter).toBe(true)
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([told, []])
    note.release()
  })

  it("has nothing offered that it erased and that two people's splits have left in another place", async () => {
    const { note, ann, ben } = await open("12", "abcdefgh")
    const heard = new Y.Doc()
    Y.applyUpdate(heard, Y.encodeStateAsUpdate(ann.doc))
    let left = 3
    note.listen({ changed: (update) => void (left-- > 0 && Y.applyUpdate(heard, update)) }, CAM)
    const made = [[ann, ann.make(split("two", 0, "ann-new"))], [ben, ben.make(split("two", 2, "ben-new"))],
      [ann, ann.make(turn("ann-new", "ann-kind"))], [ben, ben.make(split("ben-new", 1, "ben-more"))]] as const
    for (const [page, updates] of made) await sendAll(note, page, updates)
    const paragraphs = (blocks(heard).get("note")!.get("sys:children") as Y.Array<string>).toArray()
    const longest = paragraphs.reduce((one, other) => (textOf(heard, other).length > textOf(heard, one).length ? other : one))
    const gone = textOf(heard, longest).toString()[2]
    erase(longest, 2)(heard)
    await note.apply(Y.encodeStateAsUpdate(heard, await stateVector(note)), CAM, { oneAction: false })
    expect((await said(note)).map((line) => line.split(": ")[1]).join("")).toContain(gone)
    expect([ANN, BEN, CAM].flatMap((who) => offered(note, who))).toEqual([])
    note.release()
  })

  it("has an embed it erased offered to nobody as text", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, turn("two", "list"))
    await ben.send(note, (doc) => textOf(doc, "two").insertEmbed(5, { date: "today" }))
    const list = async (): Promise<number> => textOf(await loaded(note), "list").length
    expect(await list()).toBe(9)
    ben.make(erase("two", 5))
    await resend(note, ben, [])
    expect(await list()).toBe(8)
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })
})

describe("a page that did something while it was away, and was closed since", () => {
  it("has the other's words stand where they were put, once", async () => {
    const { note, ann, ben } = await open("12", "abcdefgh")
    const cam = await Page.open(note, CAM)
    await ann.send(note, drag("two", 2, 3, "two", 5))
    await ben.send(note, split("two", 5, "new"))
    await ben.send(note, turn("new", "list"))
    cam.make(join("two", "one"))
    await resend(note, cam, [])
    expect(await said(note)).toEqual(["one: 12abcdefgh", "list: fgh"])
    note.release()
  })

  it("has nothing offered back that it erased in one place and that still stands in another", async () => {
    const { note, ann, ben } = await open("12", "abcdefgh")
    const heard = new Y.Doc()
    Y.applyUpdate(heard, Y.encodeStateAsUpdate(ann.doc))
    let left = 4
    note.listen({ changed: (update) => void (left-- > 0 && Y.applyUpdate(heard, update)) }, CAM)
    const made = [[ann, ann.make(drag("two", 3, 3, "one", 1))], [ann, ann.make(split("two", 1, "ann-more"))],
      [ben, ben.make(split("two", 2, "ben-new"))], [ben, ben.make(join("ben-new", "two"))]] as const
    for (const [page, updates] of made) await sendAll(note, page, updates)
    const last = (blocks(heard).get("note")!.get("sys:children") as Y.Array<string>).toArray()
      .reduce((one, other) => (textOf(heard, other).length > textOf(heard, one).length ? other : one))
    const gone = textOf(heard, last).toString()[2]
    erase(last, 2)(heard)
    await note.apply(Y.encodeStateAsUpdate(heard, await stateVector(note)), CAM, { oneAction: false })
    const all = (await said(note)).map((line) => line.split(": ")[1]).join("")
    expect(all).toContain(gone)
    expect([ANN, BEN, CAM].flatMap((who) => offered(note, who))).toEqual([])
    note.release()
  })
})

describe("the other copy of a word", () => {
  it("is not offered where it is about to be written", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    const cam = await Page.open(note, CAM)
    await ann.send(note, drag("two", 2, 1, "one", 1))
    await ben.send(note, drag("two", 2, 1, "one", 3))
    await cam.send(note, turn("one", "list"))
    expect((await said(note)).join("")).toContain("c")
    expect([ANN, BEN, CAM].flatMap((who) => offered(note, who))).toEqual([])
    note.release()
  })

  it("is taken out only where the first is in the note once all is written", async () => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ann.send(note, split("two", 0, "new"))
    await ben.send(note, drag("two", 2, 3, "two", 0))
    expect(await said(note)).toEqual(["one: one ", "two: ", "new: cdeabfgh"])
    await ann.send(note, turn("two", "list-two"))
    expect(await said(note)).toEqual(["one: one ", "list-two: ", "new: cdeabfgh"])
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })
})

it.each([
  ["at its end", 3, "kidXY"],
  ["within it", 1, "kXYid"],
])("words typed late into a block whose parent is being changed are put where the block has gone: %s", async (_, at, now) => {
  const { note, ann, ben } = await open("parent", "kid")
  const under = (doc: Y.Doc, id: string): Y.Array<string> => blocks(doc).get(id)!.get("sys:children") as Y.Array<string>
  const nest = (id: string, parent: string): Edit => (doc) => doc.transact(() => {
    const list = under(doc, "note")
    list.delete(list.toArray().indexOf(id), 1)
    under(doc, parent).insert(0, [id])
  })
  await ann.send(note, nest("two", "one"))
  ben.receive(await diff(note, Y.encodeStateVector(ben.doc)))
  const cam = await Page.open(note, CAM)
  await ben.send(note, (doc) => doc.transact(() => {
    put(doc, "kid", wordsFrom(textOf(doc, "two")), undefined, ["affine:list", "bulleted"])
    const list = under(doc, "note")
    list.delete(list.toArray().indexOf("kid"), 1)
    under(doc, "one").insert(0, ["kid"])
    under(doc, "one").delete(1, 1)
    blocks(doc).delete("two")
  }))
  ann.receive(await diff(note, Y.encodeStateVector(ann.doc)))
  // The parent goes in one update and is there again, as another block, in the next. Between them nothing lists the other.
  await ann.send(note, remove("one"))
  await cam.send(note, type("two", at, "XY"))
  await ann.send(note, (doc) => doc.transact(() => {
    put(doc, "parent", "parent", undefined, ["affine:list", "bulleted"])
    under(doc, "parent").insert(0, ["kid"])
  }))
  expect(textOf(await loaded(note), "kid").toString()).toBe(now)
  expect(offered(note, CAM)).toEqual([])
  note.release()
})

describe("a letter typed beside words another person has moved, and erased again", () => {
  it.each([
    ["one letter", ["A"], [0], ["one: one ", "two: two"]],
    ["each of two", ["B", "A"], [0, 0], ["one: one ", "two: two"]],
    ["one of two", ["B", "A"], [1], ["one: one ", "two: Atwo"]],
  ] as const)("is gone from the note: %s", async (_, typed, erased, left) => {
    const { note, ann, ben } = await open()
    await sendAll(note, ann, [...ann.make(split("two", 0, "tail")), ...ann.make(join("tail", "two"))])
    // Ben has seen nothing of that, not even where his letters have gone since.
    for (const letter of typed) await sendAll(note, ben, ben.make(type("two", 0, letter)))
    const made = erased.flatMap((at) => ben.make(erase("two", at)))
    await sendAll(note, ben, made)
    expect(await said(note)).toEqual(left)
    await resend(note, ben, made)
    expect(await said(note)).toEqual(left)
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })
})

describe("what is offered of words erased from a copy their eraser had not seen", () => {
  const erasing = (words: string, typed: string): Edit => (doc) => doc.transact(() => {
    textOf(doc, "two").delete(textOf(doc, "two").toString().indexOf(words), words.length)
    textOf(doc, "one").insert(0, typed)
  })

  it.each([
    ["is the whole word, though some of its letters are in what was typed", "say hello now", erasing("hello", "hey there "), ["hello"]],
    ["is nothing of a word that was typed again with more in it", "say hello now", erasing("hello", "helXlo "), []],
    ["is a whole character, though half of it begins another that was typed", "ab\u{1F600}cd", erasing("\u{1F600}", "\u{1F601}"), ["\u{1F600}"]],
  ])("%s", async (_, two, mine, told) => {
    const { note, ann, ben } = await open("one ", two)
    await ann.send(note, turn("two", "list"))
    ben.make(mine)
    await resend(note, ben, [])
    expect(offered(note, ANN)).toEqual(told)
    note.release()
  })

  it("is one of two letters erased alike where one is brought", async () => {
    const { note, ann, ben } = await open("one ", "axbxc")
    await ann.send(note, turn("two", "list"))
    ben.make((doc) => doc.transact(() => {
      textOf(doc, "two").delete(3, 1)
      textOf(doc, "two").delete(1, 1)
      textOf(doc, "one").insert(0, "x")
    }))
    await resend(note, ben, [])
    expect(offered(note, ANN)).toEqual(["x"])
    note.release()
  })

  it("is offered once, when the write that takes it out is in the database", async () => {
    const { note, ann, ben } = await open("one ", "abcd")
    await ann.send(note, turn("two", "list"))
    ben.make(erase("two", 1))
    db.exec("CREATE TRIGGER full BEFORE INSERT ON human_note_updates BEGIN SELECT RAISE(ABORT, 'full'); END")
    await resend(note, ben, [])
    db.exec("DROP TRIGGER full")
    expect(await said(note)).toEqual(["one: one ", "list: abcd"])
    expect(offered(note, ANN)).toEqual([])
    await resend(note, ben, [])
    expect(await said(note)).toEqual(["one: one ", "list: acd"])
    expect(offered(note, ANN)).toEqual(["b"])
    note.release()
  })
})

/** The gateway writes Ann's late letter into the list, and takes that copy out again when her own move of it arrives. */
describe("a letter that stood twice and of which the gateway took one copy out", () => {
  async function onceTwice(words = "X"): Promise<Two & { cam: Page }> {
    const two = await open()
    await two.ben.send(two.note, turn("two", "list"))
    await two.ann.send(two.note, type("two", 3, words))
    expect(await said(two.note)).toEqual(["one: one ", `list: two${words}`])
    await two.ann.send(two.note, drag("two", 3, words.length, "one", 4))
    expect(await said(two.note)).toEqual([`one: one ${words}`, "list: two"])
    return { ...two, cam: await Page.open(two.note, CAM) }
  }

  /** More in one update than one step places, beside what else it does. */
  const muchMore = (edit: Edit): Edit => (doc) => doc.transact(() => {
    edit(doc)
    type("list", 0, "z".repeat(150_000))(doc)
  })

  it("is offered once, and whole, where what erases the other is past what one step places", { timeout: 60_000 }, async () => {
    const { note, cam } = await onceTwice("word")
    await cam.send(note, muchMore((doc) => textOf(doc, "one").delete(4, 4)))
    expect([offered(note, ANN), offered(note, CAM)]).toEqual([["word"], []])
    note.release()
  })

  it("is not offered where an action past that moves the other", { timeout: 60_000 }, async () => {
    const { note, cam } = await onceTwice("word")
    await cam.send(note, muchMore(split("one", 4, "new")))
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })

  afterEach(() => void vi.useRealTimers())

  const later = (): void => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(Date.now() + 2 * TWICE_MS)
  }

  it("is offered to its typist when the other is erased just after", async () => {
    const { note, cam } = await onceTwice()
    await cam.send(note, erase("one", 4))
    expect([offered(note, ANN), offered(note, CAM)]).toEqual([["X"], []])
    note.release()
  })

  it("is offered too when it has been moved on, and then erased", async () => {
    const { note, cam } = await onceTwice()
    await cam.send(note, split("one", 4, "new"))
    await cam.send(note, erase("new", 0))
    expect(offered(note, ANN)).toEqual(["X"])
    note.release()
  })

  it("is not offered when it is erased later by somebody who has the note open", async () => {
    const { note, cam } = await onceTwice()
    later()
    await cam.send(note, erase("one", 4))
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })

  it("is offered when the erasure comes with a page that was away, however much later", async () => {
    const { note, cam } = await onceTwice()
    const [made] = cam.make(erase("one", 4))
    later()
    await note.apply(made!, CAM, { oneAction: true, returning: true, from: cam.connection })
    expect(offered(note, ANN)).toEqual(["X"])
    note.release()
  })

  // Ben's join carries the letters to the first paragraph; Ann, who has not seen it, writes hers out and joins them back.
  it("is offered where the other copy went with an action of a page that had not seen both", async () => {
    const { note, ann, ben } = await open("12", "abcd")
    await ann.send(note, split("two", 0, "new"))
    await ben.send(note, join("two", "one"))
    expect(await said(note)).toEqual(["one: 12abcd", "new: abcd"])
    const cam = await Page.open(note, CAM)
    await ann.send(note, join("new", "two"))
    expect(await said(note)).toEqual(["one: 12abcd"])
    // Cam still sees both, and erases the one that has gone: the gateway takes the other for him.
    await cam.send(note, erase("new", 0))
    expect(await said(note)).toEqual(["one: 12bcd"])
    // To one of the two who wrote it, by whose writing the records name, and not to the one who erased it.
    expect([[...offered(note, ANN), ...offered(note, BEN)], offered(note, CAM)]).toEqual([["a"], []])
    note.release()
  })

  it("is offered after the gateway has started again", async () => {
    const { id, note, cam } = await onceTwice()
    const [made] = cam.make(erase("one", 4))
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    await again.apply(made!, CAM, { oneAction: true, returning: true, from: cam.connection })
    expect(offered(again, ANN)).toEqual(["X"])
    again.release()
  })

  it("is offered though its letter is among others typed as it is erased", async () => {
    const { note, cam } = await onceTwice()
    await cam.send(note, (doc) => doc.transact(() => {
      erase("one", 4)(doc)
      type("list", 0, "an X of my own")(doc)
    }))
    expect(offered(note, ANN)).toEqual(["X"])
    note.release()
  })

  it("is not offered where somebody who saw both erased each in turn", async () => {
    const { note, ann, ben } = await open("12", "abcd")
    await ann.send(note, split("two", 0, "new"))
    await ben.send(note, join("two", "one"))
    const cam = await Page.open(note, CAM)
    await cam.send(note, erase("new", 0))
    await cam.send(note, erase("one", 2))
    expect([offered(note, ANN), offered(note, BEN)]).toEqual([[], []])
    note.release()
  })

  it("is not offered for an erasure of another letter, or while one of it is still to be seen", async () => {
    const { note, cam } = await onceTwice()
    await cam.send(note, erase("one", 0))
    await cam.send(note, erase("list", 0))
    expect(offered(note, ANN)).toEqual([])
    note.release()
  })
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
    const told: Placed[] = []
    note.listen({ placed: (items) => void told.push(...items) }, ANN)
    const [{ id }] = note.unplaced(ANN, yes, FROM_THE_START)!
    expect(await note.undo(removal(note), BEN, yes, FROM_THE_START)).toMatchObject({ changeId: expect.any(String) as string })
    expect(await said(note)).toEqual(["one: one ", "two: two more"])
    expect(offered(note, ANN)).toEqual([])
    expect(told).toEqual([{ id, text: "" }])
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
    const [anns, bens]: Placed[][] = [[], []]
    note.listen({ placed: (items) => void anns.push(...items) }, ANN)
    note.listen({ placed: (items) => void bens.push(...items) }, BEN)
    const [{ id }] = note.unplaced(ANN, yes, FROM_THE_START)!
    await ann.send(note, split("two", 3, "new"))
    expect(await said(note)).toEqual(["one: one ", "new:  more"])
    expect(offered(note, ANN)).toEqual([])
    // Their open pages are told, and nobody else's.
    expect([anns, bens]).toEqual([[{ id, text: "" }], []])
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
    expect(reports.retract("user:ben", [], [[7, 0, 2]])).toEqual([{ id: "r", person: "user:ann", text: "cd", units: [[7, 2, 2]] }])
    expect(reports.retract("user:ben", [[7, 2, 2]])).toEqual([])
    expect(reports.retract("user:ann", [[7, 2, 2]])).toEqual([{ id: "r", person: "user:ann", text: "", units: [] }])
  })

  it("are taken back from a page that listens under another name of their typist's", async () => {
    const { note } = await reported()
    const told: Placed[] = []
    note.listen({ placed: (items) => void told.push(...items), names: () => [BEN, ANN].map(nameOf) }, BEN)
    const [{ id }] = note.unplaced(ANN, yes, FROM_THE_START)!
    await note.undo(removal(note), BEN, yes, FROM_THE_START)
    expect(told).toEqual([{ id, text: "" }])
    note.release()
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

  /** Writes `words` where nobody sees them, and takes the paragraphs they were in out of the note, all in one action. */
  const hide = (where: "block" | "cell", words: string, ids: string[]): Edit => (doc) => doc.transact(() => {
    if (where === "cell") blocks(doc).get("table")!.set("prop:cells.gone:c.text", new Y.Text(words))
    else {
      put(doc, "hidden", words)
      const list = blocks(doc).get("note")!.get("sys:children") as Y.Array<string>
      list.delete(list.toArray().indexOf("hidden"), 1)
    }
    for (const id of ids) takeAway(doc, id)
  })

  it.each(["block", "cell"] as const)("does not have another's words left out for having them in a %s nobody sees", async (where) => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ben.send(note, (doc) => doc.transact(() => {
      put(doc, "table", "", "two", ["affine:table", "text"])
      blocks(doc).get("table")!.set("prop:columns.c.columnId", "c")
    }))
    const typed = ann.make(type("two", 4, "XYZ"))
    const joined = ann.make(join("two", "one"))
    await ben.send(note, hide(where, "abcdefgh", ["one", "two"]))
    await sendAll(note, ann, typed)
    expect(offered(note, ANN)).toEqual(["XYZ"])
    await sendAll(note, ann, joined)
    expect(offered(note, ANN).join("")).toContain("abcdXYZefgh")
    note.release()
  })

  it.each(["block", "cell"] as const)("does not take words out of the note by writing them in a %s nobody sees", async (where) => {
    const { note, ann, ben } = await open("one ", "abcdefgh")
    await ben.send(note, (doc) => doc.transact(() => {
      put(doc, "table", "", "two", ["affine:table", "text"])
      blocks(doc).get("table")!.set("prop:columns.c.columnId", "c")
    }))
    await ann.send(note, turn("two", "list-two"))
    await ben.send(note, (doc) => doc.transact(() => {
      hide(where, "efgh", [])(doc)
      textOf(doc, "two").delete(4, 4)
    }))
    expect(await said(note)).toContain("list-two: abcdefgh")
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
  it.each<[Mode, number]>([["turns", 10116], ["types", 10290]])(
    "leave every word in the note once where much of it is bold: %s, %i",
    async (mode, seed) => {
      const { twice, listed, lost } = faultsOf(await playRound(db, mode, seed, 60, { rich: true }))
      expect({ twice, listed, lost }).toEqual({ twice: [], listed: [], lost: [] })
    },
  )

  // Nothing ties what an undo brings back to what it was, so the gateway has it for a new word. Known, and not to grow.
  it.each<[Mode, number, number]>([["types", 40867, 20], ["types", 30539, 32], ["turns", 50364, 32]])(
    "leave no more than one word twice where its erasure was undone while its paragraph changed kind: %s, %i",
    async (mode, seed, steps) => {
      const { twice, byPages, listed, lost } = faultsOf(await playRound(db, mode, seed, steps, { rich: true }))
      expect({ listed, lost }).toEqual({ listed: [], lost: [] })
      expect([...twice, ...byPages].length).toBeLessThanOrEqual(1)
    },
  )

  it.each<[Mode, number, number]>([["both", 492, 20], ["both", 1734, 32], ["both", 1769, 32], ["types", 70064, 32]])(
    "lose nothing, and stay as they are, where a page that has seen everything, or had once, connects or sends again: %s, %i",
    async (mode, seed, steps) => {
      const outcome = await playRound(db, mode, seed, steps)
      expect(faultsOf(outcome).lost).toEqual([])
      expect(outcome.answered.slice(1)).toEqual([outcome.answered[0], outcome.answered[0]])
    },
  )

  const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_WORDS_ROUNDS ?? 25)
  const FIRST = Number(process.env.HUNDREDFOLD_NOTES_WORDS_SEED ?? 1)
  /**
   * How many words two pages each wrote again in the first 25 rounds before late moves were put together. The gateway leaves
   * those, and it is not to make more of them.
   */
  const BY_PAGES: Record<"plain" | "rich", Record<Mode, number>> = {
    plain: { alone: 0, turns: 5, types: 3, both: 10 }, rich: { alone: 0, turns: 4, types: 16, both: 3 },
  }

  /** How many words are both in the note and offered back in those rounds: 8 of each kind before. */
  const LISTED: Partial<Record<string, number>> = { "both, rich": 2 }

  it.each(["plain", "rich"].flatMap((text) => (["alone", "turns", "types", "both"] as const).map((mode) => [mode, text] as [Mode, "plain" | "rich"])))(
    "leave every word in the note once: %s, %s",
    { timeout: 3_600_000 },
    async (mode, text) => {
      const wrong: string[] = []
      let pages = 0
      const both: string[] = []
      for (let seed = FIRST; seed < FIRST + ROUNDS; seed++) {
        const outcome = await playRound(db, mode, seed, 60, { rich: text === "rich" })
        const { twice, byPages, listed, lost } = faultsOf(outcome)
        pages += byPages.length
        if (new Set(outcome.answered).size > 1) wrong.push(`seed ${seed}: changed by pages that had nothing new`)
        both.push(...listed)
        for (const [what, keys] of Object.entries({ twice, lost })) if (keys.length) wrong.push(`seed ${seed}: ${what} ${keys.join("")}`)
      }
      if (ROUNDS !== 25 || FIRST !== 1) console.log(`${mode}, ${text}: ${pages} words written twice by two pages, ${both.length} in the note and offered`)
      else {
        expect(pages).toBeLessThanOrEqual(BY_PAGES[text][mode])
        expect(both.length, both.join("")).toBeLessThanOrEqual(LISTED[`${mode}, ${text}`] ?? 0)
      }
      expect(wrong).toEqual([])
    },
  )
})
