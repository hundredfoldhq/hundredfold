/**
 * The recorder finds what a block or a text could belong with by looking it up, not by trying every pair. A lookup
 * that leaves one out changes a record and says nothing, so each is held to the rule it stands in for, on places
 * drawn at random: whatever the rule accepts, the lookup has to offer.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { couldFollow, directlyBefore, followed, inPlace, rightAfter, tookPlace } from "../change-shape.js"
import { parentsRead } from "../change-tree.js"
import type { Place } from "../change-types.js"
import { random, type Random } from "./note-random.js"

const SEEDS = 20_000

const some = (rng: Random, list: string[], most: number): string[] =>
  Array.from({ length: rng.below(most + 1) }, () => rng.pick(list))

/** A few blocks, some of which the change added or removed, and places among them. */
function drawn(seed: number) {
  const rng = random(seed)
  const blocks = ["a", "b", "c", "d", "e", "f"].slice(0, 3 + rng.below(4))
  const churned = new Set(some(rng, blocks, 5))
  const place = (): Place => ({
    parent: rng.chance(0.8) ? "p" : "q",
    ref: [1, 1],
    index: 0,
    prev: some(rng, blocks, 3),
    next: some(rng, blocks, 3),
  })
  return { rng, blocks, churned, place }
}

/** A page of two notes, `p` and `q`, with `blocks` listed anywhere in them and in each other, as a broken tree can. */
function tree(rng: Random, blocks: string[]): Y.Map<Y.Map<unknown>> {
  const doc = new Y.Doc()
  const map = doc.getMap<Y.Map<unknown>>("blocks")
  const all = ["page", "p", "q", ...blocks]
  const flavour = (id: string) => (id === "page" ? "page" : id === "p" || id === "q" ? "note" : "paragraph")
  doc.transact(() => {
    for (const id of all) {
      const list = new Y.Array<string>()
      map.set(id, new Y.Map<unknown>([["sys:flavour", `affine:${flavour(id)}`], ["sys:children", list]]))
      const children = id === "page" ? ["p", "q"] : some(rng, rng.chance(0.1) ? all : blocks, 4)
      list.push(children)
    }
  })
  return map
}

describe("what is looked up holds every pair the rule accepts", () => {
  it("the blocks that could have taken each other's places", () => {
    let accepted = 0
    for (let seed = 0; seed < SEEDS; seed++) {
      const { rng, blocks, churned, place } = drawn(seed)
      const gones = Array.from({ length: 1 + rng.below(3) }, () => ({
        id: rng.pick(blocks),
        keys: rng.chance(0.3) ? ["k", "l"] : ["k"],
        kind: rng.pick(["one", "two"]),
        at: rng.chance(0.9) ? place() : undefined,
      }))
      const cames = Array.from({ length: 1 + rng.below(3) }, () => ({
        key: rng.chance(0.8) ? "k" : "l",
        kind: rng.pick(["one", "two", "three"]),
        place: rng.chance(0.95) ? place() : undefined,
      }))
      const near = inPlace(gones, cames, churned, (gone) => gone, (came) => came)
      const taken = gones.flatMap((gone) =>
        cames
          .filter((came) => came.place && gone.keys.includes(came.key) && gone.kind !== came.kind)
          .filter((came) => tookPlace(gone.id, came.place!, gone.at, churned))
          .map((came) => ({ gone, came })),
      )
      for (const { gone, came } of taken) {
        expect([...near.cames(gone)], `seed ${seed}`).toContain(came)
        expect([...near.gones(came)], `seed ${seed}`).toContain(gone)
      }
      accepted += taken.length
    }
    expect(accepted).toBeGreaterThan(SEEDS / 10)
  })

  it("the blocks one could stand right after", () => {
    let accepted = 0
    for (let seed = 0; seed < SEEDS; seed++) {
      const { blocks, churned, place } = drawn(seed)
      const at = place()
      const found = [...directlyBefore(at, churned)]
      for (const other of [...blocks, "p", "q"]) {
        if (!rightAfter(at, other, churned)) continue
        accepted++
        expect(found, `seed ${seed}`).toContain(other)
      }
    }
    expect(accepted).toBeGreaterThan(SEEDS / 2)
  })

  it("the blocks one could have followed as the note is read", () => {
    let accepted = 0
    for (let seed = 0; seed < SEEDS / 4; seed++) {
      const { rng, blocks, churned, place } = drawn(seed)
      const map = tree(rng, blocks)
      const parents = parentsRead(map)
      const at = place()
      const found = [...couldFollow(map, churned, parents)(at)]
      for (const other of ["page", "p", "q", ...blocks]) {
        if (!followed(map, at, other, churned, parents)) continue
        accepted++
        expect(found, `seed ${seed}`).toContain(other)
      }
    }
    expect(accepted).toBeGreaterThan(SEEDS / 8)
  })
})
