/**
 * The order kept of a text that has gone is the order every page that still has the text shows it in, whoever else typed
 * at the same spot and in whatever order their words arrive: judged against the library's own document.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import type { GoneText, UnitId } from "../change-types.js"
import { orderOf, Sequenced } from "../kept-order.js"
import { random, type Random } from "./note-random.js"

const textOf = (doc: Y.Doc): Y.Text => doc.getText("text")
const idOf = (id: Y.ID | null): UnitId | undefined => (id ? [id.client, id.clock] : undefined)

function idsOf(text: Y.Text): string[] {
  const ids: string[] = []
  for (let item = text._start; item; item = item.right) for (let i = 0; i < item.length; i++) ids.push(`${item.id.client}:${item.id.clock + i}`)
  return ids
}

/** One thing typed or erased at random on a page. */
function edit(page: Y.Doc, rng: Random): void {
  const text = textOf(page)
  if (text.length && rng.chance(0.25)) return text.delete(rng.below(text.length), 1)
  text.insert(rng.chance(0.3) ? text.length : rng.below(text.length + 1), "abc".slice(0, 1 + rng.below(3)))
}

/** What a page typed since `before`, each stretch with what it was typed between. */
function typedSince(page: Y.Doc, before: Map<number, number>): GoneText[] {
  const found: GoneText[] = []
  for (const struct of Y.decodeUpdate(Y.encodeStateAsUpdate(page, Y.encodeStateVector(before))).structs) {
    if (!(struct instanceof Y.Item)) continue
    const [after, right] = [idOf(struct.origin), idOf(struct.rightOrigin)]
    found.push({
      block: "b", path: ["prop:text"], text: [1, 0], order: [[struct.id.client, struct.id.clock, struct.length]],
      ...(after && { after }), ...(right && { before: right }), ...(!after && !right && { alone: true }),
    })
  }
  return found
}

function play(seed: number): { kept: string[]; real: string[] } {
  const rng = random(seed)
  const pages = [1, 2, 3].map(() => {
    const page = new Y.Doc()
    page.clientID = 1 + rng.below(1_000_000)
    return page
  })
  const share = (): void => {
    for (const from of pages) for (const to of pages) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)))
  }
  for (let i = rng.below(8); i > 0; i--) {
    edit(rng.pick(pages), rng)
    if (rng.chance(0.5)) share()
  }
  share()
  // The text goes as one page has it, with what that page typed unseen by the others.
  for (let i = rng.below(4); i > 0; i--) edit(pages[0], rng)
  const went = pages[0]
  const gone = new Sequenced("b", ["prop:text"], [1, 0])
  gone.add({ block: "b", path: ["prop:text"], text: [1, 0], ...orderOf(textOf(went), (item) => item.deleted) })
  // The others type on, and it arrives in any order of pages, each page's own in its order.
  const queues = pages.slice(1).map((page) => {
    const queue: GoneText[] = []
    for (let i = rng.below(6); i > 0; i--) {
      const before = Y.decodeStateVector(Y.encodeStateVector(page))
      edit(page, rng)
      queue.push(...typedSince(page, before))
    }
    return queue
  })
  while (queues.some((queue) => queue.length)) {
    const queue = rng.pick(queues.filter((one) => one.length))
    gone.add(queue.shift()!)
    if (rng.chance(0.5)) void gone.ids
  }
  share()
  return { kept: [...gone.ids.all()].map(([client, clock]) => `${client}:${clock}`), real: idsOf(textOf(pages[1])) }
}

describe("the order of a text that has gone", () => {
  it("is the one its pages have, with what arrives for it later", () => {
    for (let seed = 1; seed <= 1_000; seed++) {
      const { kept, real } = play(seed)
      expect(kept, `seed ${seed}`).toEqual(real)
    }
  })

  it("holds an id once, though it is told of twice", () => {
    const gone = new Sequenced("b", ["prop:text"], [1, 0])
    const about = { block: "b", path: ["prop:text"], text: [1, 0] as UnitId }
    gone.add({ ...about, order: [[1, 1, 3]] })
    gone.add({ ...about, order: [[2, 0, 2]], after: [1, 1], before: [1, 2] })
    gone.add({ ...about, order: [[2, 0, 2]], after: [1, 1], before: [1, 2] })
    expect([...gone.ids.all()].map(String)).toEqual(["1,1", "2,0", "2,1", "1,2", "1,3"])
  })
})
