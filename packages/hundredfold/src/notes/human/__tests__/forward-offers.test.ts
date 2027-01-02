/** The rules of what is offered of an erasure that no round of two typists comes to by itself. */
import * as Y from "yjs"
import { describe, expect, it, vi } from "vitest"
import type { UnitId } from "../change-types.js"
import { leftOfTwo, toOffer } from "../forward-offers.js"
import { Places } from "../forward-places.js"
import { IdRanges } from "../id-ranges.js"
import type { Recorded } from "../live-types.js"
import type { Unit } from "../taken-out.js"
import { writeStart } from "./live-world.js"
import { put } from "./two-typists.js"

/** The letters of `word`, typed one after another by one writer. */
const typed = (client: number, word: string): Unit[] =>
  [...word].map((char, clock) => ({ id: [client, clock], origin: null, right: null, parent: null, char, erased: false }))

interface Erasure {
  /** Taken out by the sender's own list, and what an answer to a sync only says was erased. */
  named?: Unit[]
  told?: Unit[]
  /** What the gateway takes out for them. */
  erased?: Unit[]
  /** Copies of one letter: one of them stayed where the gateway took a second out. */
  copies?: Unit[][]
  /** What the update writes, each apart. */
  brought?: string[]
  /** Told of each time the change records are asked about. */
  asked?: () => void
}

/** What is offered of that, at once or by the write that takes out the last, where no letter is left anywhere. */
function offered({ named = [], told = [], erased = [], copies = [], brought = [], asked }: Erasure): string {
  const all = [...named, ...told, ...erased, ...copies.flat()]
  const same = (id: UnitId): UnitId[] =>
    (copies.find((some) => some.some((one) => String(one.id) === String(id))) ?? [])
      .map((one) => one.id).filter((other) => String(other) !== String(id))
  const kept = new IdRanges()
  for (const [first] of copies) kept.add(first!.id)
  const places = {
    keptOfTwo: () => (asked?.(), kept),
    isFrom: (ids: IdRanges, id: UnitId) => [id, ...same(id)].some((one) => ids.has(one)),
    other: (id: UnitId, test: (other: UnitId) => boolean) => same(id).find(test),
    inView: () => null,
    charOf: (id: UnitId) => all.find((one) => String(one.id) === String(id))?.char,
  } as unknown as Places

  const doc = new Y.Doc()
  doc.clientID = 99
  // Each at the start, so that no two are held as one.
  for (const stretch of brought) doc.getText("t").insert(0, stretch)
  const deletes = new Map(named.map(({ id: [client] }) => [client, [{ clock: 0, len: 100 }]]))
  const { offered: atOnce, onceOut } = toOffer(places, {
    added: brought.length ? [[99, 0, brought.join("").length]] : [],
    sent: Y.encodeStateAsUpdate(doc),
    deletes,
    oneAction: false,
    returning: true,
    taken: { late: [], unseen: new Set(), words: named.map(({ id, char }) => ({ id, text: char! })) },
  }, { again: [], erased: erased.map((one) => one.id) }, told)
  return [...atOnce, ...onceOut].map((one) => one.char).join("")
}

describe("what is offered of an erasure", () => {
  it("has a letter once, though two copies of it are the last to go", () => {
    const [one, two] = [typed(1, "X"), typed(2, "X")]
    expect(offered({ named: [one[0]!, two[0]!], copies: [[one[0]!, two[0]!]] })).toBe("X")
  })

  it("has a letter once that is both said to be erased and the last of two", () => {
    const [one, two] = [typed(1, "X"), typed(2, "X")]
    expect(offered({ told: one, erased: one, copies: [[one[0]!, two[0]!]] })).toBe("X")
  })

  it("goes by each word by itself", () => {
    // The letters of one word turn up in what is brought, which says nothing of the other.
    expect(offered({ told: typed(1, "ab cd"), brought: ["ba"] })).toBe("cd")
  })

  it("gives a stretch to the word it is the whole of, before one it is a piece of", () => {
    expect(offered({ told: [...typed(1, "wash"), ...typed(2, "was")], brought: ["was"] })).toBe("wash")
  })

  it("finds a word moved with something typed into its middle, and not one typed anew from its letters", () => {
    const [one, beside, other] = [typed(1, "de"), typed(2, "f"), typed(3, "de")]
    const last = { named: [...one, ...beside], copies: [[one[0]!, other[0]!], [one[1]!, other[1]!]] }
    expect(offered({ ...last, brought: ["d", "X", "ef"] })).toBe("")
    expect(offered({ ...last, brought: ["ed"] })).toBe("de")
    expect(offered({ ...last, brought: ["d", "X", "eQ"] })).toBe("de")
  })

  it("offers more and never less where there is too much to compare", () => {
    const [one, beside, other] = [typed(1, "X"), typed(2, "a"), typed(3, "X")]
    // Many words, each of which the long stretch accounts for.
    const many = Array.from({ length: 300 }, (_, i) => typed(100 + i, "z")[0]!)
    const moved = { named: [...one, ...beside], told: many, copies: [[one[0]!, other[0]!]] }
    expect(offered({ ...moved, brought: ["aX", "z".repeat(1_000)] })).toBe("")
    expect(offered({ ...moved, brought: ["aX", "z".repeat(100_000)] })).toBe("X")
  })

  it("asks nothing of the records where nothing is taken out, as with an ordinary key", () => {
    const asked = vi.fn()
    expect(offered({ brought: ["x"], asked })).toBe("")
    expect(asked).not.toHaveBeenCalled()
  })

  it("has no space left over from a word that was moved in two parts", () => {
    expect(offered({ told: typed(1, "abcd "), brought: ["ab", "cd"] })).toBe("")
  })

  it("takes the last of two as moved where what holds it was all taken out, and not where it was typed anew", () => {
    const [one, beside, other] = [typed(1, "X"), typed(2, "a"), typed(3, "X")]
    const moved = { named: [...one, ...beside], copies: [[one[0]!, other[0]!]] }
    expect(offered({ ...moved, brought: ["aX"] })).toBe("")
    expect(offered({ ...moved, brought: ["bX"] })).toBe("X")
  })
})

describe("the letters that stood twice", () => {
  /** "abc" typed, and copied into a second paragraph by what the records say. */
  function copied() {
    const doc = new Y.Doc()
    writeStart(doc)
    put(doc, "from", "abc")
    put(doc, "to", "abc", "from")
    const textOf = (block: string) => (doc.getMap("blocks").get(block) as Y.Map<unknown>).get("prop:text") as Y.Text
    const idOf = (block: string): UnitId => [textOf(block)._start!.id.client, textOf(block)._start!.id.clock]
    const [from, to] = [idOf("from"), idOf("to")]
    const record = { by: { person: "user:ann" }, record: { steps: [], replaced: [], copies: [[...from, ...to, 3]] } }
    const places = new Places(doc, () => [record as unknown as Recorded])
    // The first is taken out with its block, and no list names its letters.
    const given = {
      added: [], sent: new Uint8Array(), deletes: new Map(), oneAction: true, returning: false,
      taken: { late: [], unseen: new Set<string>(), words: [{ id: from, text: "abc" }] },
    }
    return { places, given, from, to, textOf }
  }

  /** "abcdef" in one paragraph and others like it, with what the records say was copied from where to where. */
  function moved(copies: (at: (block: string, from: number) => UnitId) => (UnitId | number)[][], ...others: string[]) {
    const doc = new Y.Doc()
    writeStart(doc)
    const blocks = ["from", ...others]
    blocks.forEach((block, i) => put(doc, block, "abcdef", blocks[i - 1]))
    const textOf = (block: string) => (doc.getMap("blocks").get(block) as Y.Map<unknown>).get("prop:text") as Y.Text
    const at = (block: string, from: number): UnitId => {
      const { client, clock } = textOf(block)._start!.id
      return [client, clock + from]
    }
    const record = { by: { person: "user:ann" }, record: { steps: [], replaced: [], copies: copies(at).map((copy) => copy.flat()) } }
    const places = new Places(doc, () => [record as unknown as Recorded])
    const given = {
      added: [], sent: new Uint8Array(), deletes: new Map(), oneAction: true, returning: false,
      taken: { late: [], unseen: new Set<string>(), words: [{ id: at("from", 0), text: "abcdef" }] },
    }
    return { places, given, at, textOf }
  }

  it("are paired stretch by stretch where two that stand side by side went to different places", () => {
    // Each half went to the other half of the second paragraph.
    const { places, given, at } = moved((at) => [[at("from", 0), at("to", 3), 3], [at("from", 3), at("to", 0), 3]], "to")
    expect(leftOfTwo(places, given, [])).toEqual([[...at("from", 0), ...at("to", 3), 3], [...at("from", 3), ...at("to", 0), 3]])
  })

  it("are paired no further than what was copied, where nothing was made of the rest", () => {
    const { places, given, at } = moved((at) => [[at("from", 0), at("to", 0), 3]], "to")
    expect(leftOfTwo(places, given, [])).toEqual([[...at("from", 0), ...at("to", 0), 3]])
  })

  it("are paired from where a further copy begins, part of the way along a stretch", () => {
    const { places, given, at, textOf } = moved((at) => [[at("from", 0), at("to", 0), 6], [at("from", 2), at("third", 2), 4]], "to", "third")
    // The first copy has gone, so only the letters that were copied again stand anywhere else.
    textOf("to").delete(0, 6)
    expect(leftOfTwo(places, given, [])).toEqual([[...at("from", 2), ...at("third", 2), 4]])
  })

  it("are each paired with the copy that stays", () => {
    const { places, given, from, to } = copied()
    expect(leftOfTwo(places, given, [])).toEqual([[...from, ...to, 3]])
  })

  it("leave out one whose copy had gone already, and none of those after it", () => {
    const { places, given, from, to, textOf } = copied()
    textOf("to").delete(0, 1)
    expect(leftOfTwo(places, given, [])).toEqual([[from[0], from[1] + 1, to[0], to[1] + 1, 2]])
  })

  it("leave out one whose copy the gateway takes out, and none of those after it", () => {
    const { places, given, from, to } = copied()
    expect(leftOfTwo(places, given, [to])).toEqual([[from[0], from[1] + 1, to[0], to[1] + 1, 2]])
  })
})
