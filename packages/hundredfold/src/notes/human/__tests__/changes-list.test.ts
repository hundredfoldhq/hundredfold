/**
 * A child list is read without making anything for each entry, and a parent is looked for without reading the whole
 * tree. Either going wrong changes a record and says nothing, so each is held to the plain way of doing it.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChildList } from "../change-list.js"
import { childRefs, parentsOf, parentsRead, placeOf, type ChildRef } from "../change-tree.js"
import type { UnitId } from "../change-types.js"
import { live, unitKey } from "../change-values.js"
import { random, type Random } from "./note-random.js"

const SEEDS = 1_500

/** Two writers of one list, so that it holds entries of both with their ids in no order. */
function written(rng: Random) {
  const docs = [new Y.Doc(), new Y.Doc()]
  docs.forEach((doc, i) => (doc.clientID = 5 + i))
  let fresh = 0
  const sync = () => {
    Y.applyUpdate(docs[0], Y.encodeStateAsUpdate(docs[1]))
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]))
  }
  const edit = (): void => {
    const list = rng.pick(docs).getArray<string>("list")
    if (list.length && rng.chance(0.4)) {
      const at = rng.below(list.length)
      list.delete(at, 1 + rng.below(Math.min(4, list.length - at)))
    } else {
      list.insert(rng.below(list.length + 1), Array.from({ length: 1 + rng.below(5) }, () => `c${fresh++}`))
    }
    if (rng.chance(0.4)) sync()
  }
  return { list: docs[0].getArray<string>("list"), edit, sync }
}

const same = (a: ChildRef, b: ChildRef): boolean => unitKey(a.ref) === unitKey(b.ref)

/** How many entries two arrays begin with and end with by the same references, counted one at a time. */
function counted(a: ChildRef[], b: ChildRef[]): [number, number] {
  const limit = Math.min(a.length, b.length)
  let start = 0
  while (start < limit && same(a[start], b[start])) start++
  let end = 0
  while (end < limit - start && same(a[a.length - 1 - end], b[b.length - 1 - end])) end++
  return [start, end]
}

describe("a child list", () => {
  it("reads as the array of its entries does, and finds where two of them differ", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = random(seed)
      const { list, edit, sync } = written(rng)
      for (let i = rng.below(15); i > 0; i--) edit()
      const [before, was] = [ChildList.read(list as Y.Array<unknown>, live), childRefs(list)]
      for (let i = rng.below(6); i > 0; i--) edit()
      sync()
      const [after, is] = [ChildList.read(list as Y.Array<unknown>, live), childRefs(list)]
      expect(before.slice(), `seed ${seed}`).toEqual(was)
      expect(after.slice(), `seed ${seed}`).toEqual(is)
      expect(ChildList.alike(before, after), `seed ${seed}`).toEqual(counted(was, is))

      for (const [i, entry] of was.entries()) expect(before.indexOf(entry.ref), `seed ${seed}`).toBe(i)
      if (!was.length) continue
      const at = rng.below(was.length)
      expect(placeOf("p", before, at), `seed ${seed}`).toEqual(placeOf("p", was, at))
      expect(before.names(at - 2, at + 3), `seed ${seed}`).toEqual(was.slice(Math.max(at - 2, 0), at + 3).map((e) => e.child))
    }
  })

  it("knows a renamed entry by its new reference alone, and only in the copy it was renamed in", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = random(seed)
      const { list, edit } = written(rng)
      for (let i = 1 + rng.below(10); i > 0; i--) edit()
      const read = ChildList.read(list as Y.Array<unknown>, live)
      const was = childRefs(list)
      const renamed = read.shared()
      const plain = was.map((entry) => ({ ...entry }))
      const given: UnitId[] = []
      for (let i = 0; plain.length && i < 8; i++) {
        // One in use, or one that was given up.
        const old = given.length && rng.chance(0.3) ? rng.pick(given) : rng.pick(plain).ref
        const fresh: UnitId = [7, i]
        renamed.rename(old, fresh)
        const entry = plain.find((one) => unitKey(one.ref) === unitKey(old))
        if (!entry) continue
        given.push(entry.ref)
        entry.ref = fresh
      }
      expect(renamed.slice(), `seed ${seed}`).toEqual(plain)
      for (const [i, entry] of plain.entries()) expect(renamed.indexOf(entry.ref), `seed ${seed}`).toBe(i)
      for (const ref of given) expect(renamed.indexOf(ref), `seed ${seed} ${ref}`).toBeUndefined()
      expect(read.slice(), `seed ${seed}`).toEqual(was)
    }
  })
})

describe("looking for parents one at a time", () => {
  it("answers as reading the whole tree does, however broken the tree is", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const rng = random(seed)
      // Nothing deleted is cleared away, as nothing is while the transaction that deleted it is being read.
      const blocks = new Y.Doc({ gc: false }).getMap<Y.Map<unknown>>("blocks")
      const all = Array.from({ length: 2 + rng.below(9) }, (_, i) => `b${i}`)
      for (const id of all) {
        const block = new Y.Map<unknown>()
        blocks.set(id, block)
        if (rng.chance(0.15)) continue
        const children = new Y.Array<string>()
        block.set("sys:children", children)
        for (let i = rng.below(4); i > 0; i--) children.insert(rng.below(children.length + 1), [rng.pick(all)])
        if (children.length && rng.chance(0.3)) children.delete(rng.below(children.length), 1)
      }
      if (rng.chance(0.4)) blocks.delete(rng.pick(all))
      const whole = parentsOf(blocks)
      const read = parentsRead(blocks)
      for (let i = 0; i < 12; i++) {
        const child = rng.pick(all)
        expect(read(child), `seed ${seed} ${child}`).toBe(whole.get(child)?.[0])
      }
    }
  })
})
