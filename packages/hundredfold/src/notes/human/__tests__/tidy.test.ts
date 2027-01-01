import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { dropEmptyMarks } from "../tidy.js"
import { random, type Random } from "./note-random.js"

/** A note with one text in a block and one nested in it, as a table cell is. */
function note(): Y.Doc {
  const doc = new Y.Doc()
  const cells = new Y.Map([["row", new Y.Map([["column", new Y.Text("a word here")]])]])
  doc.getMap("blocks").set("a", new Y.Map<unknown>([["prop:text", new Y.Text("a word here")], ["prop:cells", cells]]))
  return doc
}

type Block = Y.Map<unknown>
const block = (doc: Y.Doc): Block => doc.getMap<Block>("blocks").get("a")!
const texts = (doc: Y.Doc): Y.Text[] => {
  const cells = block(doc).get("prop:cells") as Y.Map<Y.Map<Y.Text>>
  return [block(doc).get("prop:text") as Y.Text, cells.get("row")!.get("column")!]
}

const shown = (doc: Y.Doc): unknown => texts(doc).map((text) => text.toDelta())
const stored = (doc: Y.Doc): string => Buffer.from(Y.encodeStateAsUpdate(doc)).toString("latin1")

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
}

/** Two writers who have the same note, each doing something the other has not seen, then both having both. */
function merged(one: (text: Y.Text) => void, other: (text: Y.Text) => void, first?: (text: Y.Text) => void): Y.Doc {
  const a = note()
  const b = new Y.Doc()
  for (const text of texts(a)) first?.(text)
  sync(a, b)
  for (const text of texts(a)) one(text)
  for (const text of texts(b)) other(text)
  sync(a, b)
  return a
}

const link = (to: string) => (text: Y.Text): void => text.format(2, 4, { link: to })

function edit(text: Y.Text, rng: Random, tag: string): void {
  const at = rng.below(text.length + 1)
  const length = Math.min(1 + rng.below(4), text.length - at)
  const value = rng.chance(0.3) ? null : `${tag}${rng.below(1000)}`
  const what = rng.below(4)
  if (what === 0) text.insert(at, rng.text(1 + rng.below(3)), rng.chance(0.5) && value ? { link: value } : {})
  else if (length <= 0) return
  else if (what === 1) text.delete(at, length)
  else text.format(at, length, what === 2 ? { link: value } : { bold: value && true })
}

/** Each does a few things the other has not seen, then both have both. */
function apart(a: Y.Doc, b: Y.Doc, rng: Random, round: number): void {
  for (const [doc, tag] of [[a, "A"], [b, "B"]] as const) {
    for (let i = rng.below(5); i >= 0; i--) edit(rng.pick(texts(doc)), rng, `${tag}${round}-`)
  }
  sync(a, b)
}

describe("taking out marks that mark nothing", () => {
  it.each([
    ["a link given again", merged(() => {}, () => {}, (text) => { link("GONE")(text); link("kept")(text) })],
    ["two links given at once", merged(link("GONE"), link("kept"))],
  ])("forgets the value of %s", (_name, doc) => {
    const before = shown(doc)
    const held = stored(doc)
    dropEmptyMarks(doc)
    expect(shown(doc)).toEqual(before)
    // Which of two links given at once stands is not for this to say: the one that shows nowhere goes.
    const dead = ["GONE", "kept"].filter((to) => !JSON.stringify(before).includes(to))
    expect(dead.length).toBeGreaterThan(0)
    for (const to of dead) {
      expect(held).toContain(to)
      expect(stored(doc)).not.toContain(to)
    }
  })

  it("leaves the end of a mark, so what was typed after it elsewhere arrives without it", () => {
    const a = note()
    texts(a)[0].format(0, texts(a)[0].length, { bold: true })
    const b = new Y.Doc()
    sync(a, b)
    texts(b)[0].insert(texts(b)[0].length, " more", {})

    dropEmptyMarks(a)
    sync(a, b)

    expect(texts(a)[0].toDelta()).toEqual([{ insert: "a word here", attributes: { bold: true } }, { insert: " more" }])
  })

  it("leaves a note that has nothing to tidy untouched", () => {
    const doc = merged(link("kept"), (text) => text.insert(0, "so ", { bold: true }))
    let changed = false
    doc.on("update", () => { changed = true })
    dropEmptyMarks(doc)
    expect(changed).toBe(false)
  })

  it("changes what no character shows, and leaves no value that none does", () => {
    let dead = 0
    for (let seed = 1; seed <= 2000; seed++) {
      const rng = random(seed, "letters")
      const a = note()
      const b = new Y.Doc()
      sync(a, b)
      for (let round = 0; round < 4; round++) apart(a, b, rng, round)
      const before = shown(a)
      const values = (of: string): Set<string> => new Set(of.match(/[AB]\d-\d+/g))
      const held = values(stored(a))
      const live = values(JSON.stringify(before))
      dead += [...held].filter((value) => !live.has(value)).length

      dropEmptyMarks(a)

      expect(shown(a), `seed ${seed}`).toEqual(before)
      expect([...values(stored(a))].filter((value) => !live.has(value)), `seed ${seed}`).toEqual([])
      sync(a, b)
      expect(shown(b), `seed ${seed}`).toEqual(before)
    }
    expect(dead).toBeGreaterThan(0)
  }, 120_000)
})
