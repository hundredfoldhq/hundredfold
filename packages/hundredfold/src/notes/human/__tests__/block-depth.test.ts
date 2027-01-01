/**
 * A note's blocks go only so deep (specs/025-notes-canvas): a page's update that takes them further is refused, and a note
 * that already holds blocks further down is read, and mended, with them brought up.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { startsTooDeep } from "../agent-limits.js"
import { MAX_BLOCK_DEPTH } from "../block-depth.js"
import { findBreaks, repairTree, tooDeep } from "../repair.js"
import type { LiveNote, LiveNotes } from "../live.js"
import { testNotes, writing } from "./in-process.js"
import { addBlock, addNoteRow, blocks, children, loaded, Page, PERSON, read, textOf, writeStart, yes } from "./live-world.js"

/** The page is at 0 and its card at 1, so this many blocks, each under the one before, reach the bound from the card. */
const ROOM = MAX_BLOCK_DEPTH - 1

/** `count` list items, each under the one before, the first under `under`, or listed by nobody. */
function chain(doc: Y.Doc, name: string, count: number, under: string | null = "note"): void {
  let parent = under ?? undefined
  for (let i = 0; i < count; i++) {
    addBlock(doc, `${name}${i}`, "affine:list", parent, { "prop:text": new Y.Text(`${name}${i}`) })
    parent = `${name}${i}`
  }
}

/** The words of the note in the order they are read. */
function inOrder(doc: Y.Doc, from = "note"): string[] {
  return children(doc, from).toArray().flatMap((id) => [textOf(doc, id).toString(), ...inOrder(doc, id)])
}

const made = (count: number, ...more: [name: string, count: number, under: string][]): Y.Doc => {
  const doc = new Y.Doc()
  writeStart(doc)
  chain(doc, "a", count)
  for (const [name, length, under] of more) chain(doc, name, length, under)
  return doc
}

describe("a tree with blocks deeper than a note goes", () => {
  it("is no break down to the bound", () => {
    const doc = made(ROOM)
    expect(findBreaks(doc)).toEqual([])
    expect(tooDeep(doc)).toBe(0)
  })

  it("is mended with no block or word lost, in the order it was read", () => {
    const doc = made(ROOM + 20, ["b", 3, `a${ROOM - 1}`], ["c", 2, `a${ROOM - 3}`])
    const words = inOrder(doc)
    const count = blocks(doc).size
    expect(findBreaks(doc).every((one) => one.deep)).toBe(true)
    repairTree(doc)
    expect(findBreaks(doc)).toEqual([])
    expect(tooDeep(doc)).toBe(0)
    expect(blocks(doc).size).toBe(count)
    expect(inOrder(doc)).toEqual(words)
    const once = Y.encodeStateVector(doc)
    repairTree(doc)
    expect(Y.encodeStateVector(doc)).toEqual(once)
  })

  it("is mended where what was cut off is put back further down than a note goes", () => {
    const doc = made(3)
    chain(doc, "loose", ROOM + 5, null)
    repairTree(doc)
    expect(findBreaks(doc)).toEqual([])
    expect(inOrder(doc)).toContain(`loose${ROOM + 4}`)
  })
})

describe("mending many blocks at the bound", () => {
  /** A note with `pairs` blocks side by side at the last level, each with one below it. */
  function wide(pairs: number): Y.Doc {
    const doc = made(ROOM - 1)
    doc.transact(() => {
      for (let i = 0; i < pairs; i++) {
        addBlock(doc, `w${i}`, "affine:list", `a${ROOM - 2}`, { "prop:text": new Y.Text(`w${i}`) })
        addBlock(doc, `x${i}`, "affine:list", `w${i}`, { "prop:text": new Y.Text(`x${i}`) })
      }
    })
    return doc
  }

  it("keeps their order, in good time", () => {
    const doc = wide(4000)
    const words = inOrder(doc)
    const from = performance.now()
    repairTree(doc)
    // Far more than it takes.
    expect(performance.now() - from).toBeLessThan(5_000)
    expect(findBreaks(doc)).toEqual([])
    expect(inOrder(doc)).toEqual(words)
  }, 60_000)

  it("takes only what is past the bound, not what a listing left alone also names", () => {
    const doc = made(ROOM + 10)
    children(doc, `a${ROOM + 5}`).push(["a5"])
    repairTree(doc, findBreaks(doc).filter((one) => one.block !== "a5"))
    expect(findBreaks(doc).filter((one) => one.cutOff)).toEqual([])
    expect(tooDeep(doc)).toBe(0)
  })
})

describe("the start of a line an agent sends", () => {
  it("is past the bound by its marks, and by how far in it is set with them", () => {
    const deeper = Array.from({ length: 4 }, (_, i) => `${" ".repeat(i * 100)}${"- ".repeat(50)}word`).join("\n")
    expect(startsTooDeep(deeper)).toBe(true)
    expect(startsTooDeep(`> ${" ".repeat(400)}- word`)).toBe(true)
    expect(startsTooDeep(`${"  ".repeat(ROOM - 1)}- word`)).toBe(false)
    expect(startsTooDeep(`${" ".repeat(1000)}word`)).toBe(false)
  })

  it("counts no divider's own marks, in a quote or out of one", () => {
    const divider = "- ".repeat(MAX_BLOCK_DEPTH + 5)
    for (const line of [divider, `> ${divider}`, `> > ${divider}`]) expect(startsTooDeep(line), line).toBe(false)
    expect(startsTooDeep(`${"> ".repeat(MAX_BLOCK_DEPTH + 1)}${divider}`)).toBe(true)
  })
})

describe("a page and the bound", () => {
  let db: ReturnType<typeof initDb>
  let live: LiveNotes

  beforeAll(() => {
    db = initDb()
  })
  beforeEach(() => {
    vi.useFakeTimers()
    live = testNotes(db, { takes: () => 0 })
  })
  afterEach(async () => {
    await live.close()
    vi.useRealTimers()
  })
  afterAll(() => __closeDbForTest())

  /** A note as its page starts it, with what code then put in it. */
  async function holding(put: (doc: Y.Doc) => void = () => {}): Promise<{ note: LiveNote; page: Page }> {
    const note = live.open(addNoteRow(db))
    await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
    await note.write(PERSON, writing((doc) => ({ result: put(doc) })), yes)
    return { note, page: await Page.open(note) }
  }
  const send = (note: LiveNote, page: Page, edit: (doc: Y.Doc) => void) =>
    note.apply(Y.mergeUpdates(page.make(edit)), PERSON)

  it("is taken down to it, and refused as too large past it", async () => {
    const { note, page } = await holding()
    expect(await send(note, page, (doc) => chain(doc, "a", ROOM))).toHaveProperty("seq")
    expect(await send(note, page, (doc) => chain(doc, "past", 1, `a${ROOM - 1}`))).toEqual({ refused: "large" })
    expect((await loaded(note)).getMap("blocks").has("past0")).toBe(false)
  })

  it("is refused for moving what is there past it", async () => {
    const half = Math.ceil(ROOM / 2) + 1
    const { note, page } = await holding()
    expect(await send(note, page, (doc) => {
      chain(doc, "a", half)
      chain(doc, "b", half)
    })).toHaveProperty("seq")
    const move = (doc: Y.Doc): void => {
      children(doc, "note").delete(children(doc, "note").toArray().indexOf("b0"), 1)
      children(doc, `a${half - 1}`).push(["b0"])
    }
    expect(await send(note, page, move)).toEqual({ refused: "large" })
  })

  it("of a note stored past it reads it brought up, takes typing in it, and has it mended", async () => {
    const { note, page } = await holding((doc) => chain(doc, "a", ROOM + 10))
    /** A read waits for a sound tree, so time has to pass while it does. */
    const passing = async <T>(work: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(60_000)
      return work
    }
    const words = await passing(read(note, (doc) => {
      expect(tooDeep(doc)).toBe(0)
      return inOrder(doc)
    }))
    expect(words).toContain(`a${ROOM + 9}`)
    expect(await send(note, page, (doc) => void textOf(doc, "a0").insert(0, "typed "))).toHaveProperty("seq")
    const doc = await passing(loaded(note))
    expect(tooDeep(doc)).toBe(0)
    expect(inOrder(doc)).toEqual(words.map((word) => (word === "a0" ? "typed a0" : word)))
  })
})
