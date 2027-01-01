/**
 * What the editor's own store writes goes into a live note: three people with the real BlockSuite store making random
 * edits, some of them at once. Nothing of theirs is refused or left waiting, and everybody ends with the same note.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { type LiveNote, type LiveNotes } from "../live.js"
import { findBreaks } from "../repair.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { testNotes } from "./in-process.js"
import { addNoteRow, loaded, onDisk, plain, diff } from "./live-world.js"
import { KINDS, makeOp, random, seedOps } from "./note-random.js"
import { read, run, type Person, type World } from "./note-world.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes
let library: BlockSuite

beforeAll(async () => {
  library = await loadBlockSuite()
  db = initDb()
  vi.useFakeTimers()
  live = testNotes(db)
}, 60_000)
afterAll(async () => {
  await live.close()
  vi.useRealTimers()
  __closeDbForTest()
})

async function open(note: LiveNote, name: string): Promise<Person> {
  const person: Person = { name, store: library.createStore(), held: [], offline: true, stale: false }
  Y.applyUpdate(person.store.spaceDoc, await diff(note), "sync")
  person.store.spaceDoc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "sync") person.held.push(update)
  })
  return person
}

async function send(note: LiveNote, person: Person): Promise<void> {
  for (const update of person.held.splice(0)) {
    expect(await note.apply(update, { person: person.name }, { oneAction: true })).toHaveProperty("seq")
  }
}

/** Edits made at once can leave the tree broken, which the gateway mends in its own time, a break at a time. */
async function mended(note: LiveNote): Promise<void> {
  for (let look = 0; look < 3 && findBreaks(await loaded(note)).length; look++) await vi.advanceTimersByTimeAsync(2_100)
  expect(findBreaks(await loaded(note))).toEqual([])
}

describe("the editor's store", () => {
  // One update puts back every paragraph and every bold word, each beside what was there.
  it("can have everything selected, deleted and brought back by undo", async () => {
    const id = addNoteRow(db)
    const note = live.open(id)
    const person = await open(note, "first")
    const { store } = person
    store.addBlock("affine:page", { id: "page" })
    store.addBlock("affine:note", { id: "note" }, "page")
    const ids: string[] = []
    store.transact(() => {
      for (let i = 0; i < 1_600; i++) {
        const block = store.addBlock("affine:paragraph", { text: library.text("one two three four five six") }, "note")
        ids.push(block)
        for (const at of [0, 8, 19]) store.getBlock(block)!.model.text!.format(at, 3, { bold: true })
      }
    })
    await send(note, person)
    const whole = plain(await loaded(note))
    store.captureSync()
    store.transact(() => {
      for (const block of [...ids].reverse()) store.deleteBlock(store.getBlock(block)!.model)
    })
    await send(note, person)
    store.undo()
    await send(note, person)
    await mended(note)
    expect(plain(await loaded(note))).toEqual(whole)
    store.close()
  }, 120_000)

  it("writes nothing a live note refuses", async () => {
    const seed = Number(process.env.NOTES_SEED ?? Date.now() % 1e9)
    const rng = random(seed)
    const world = { library, actions: new WeakSet<Uint8Array>() } as unknown as World
    for (let round = 0; round < 8; round++) {
      const id = addNoteRow(db)
      const note = live.open(id)
      const first = await open(note, "first")
      first.store.addBlock("affine:page", { id: "page" })
      first.store.addBlock("affine:note", { id: "note" }, "page")
      // With ids of the editor's own making.
      for (let i = 0; i < 20; i++) first.store.addBlock("affine:paragraph", { text: library.text("x") }, "note")
      for (const op of seedOps(rng)) run(world, first, op)
      await send(note, first)
      let people = [first, await open(note, "second"), await open(note, "third")]
      for (let step = 0; step < 60; step++) {
        const person = rng.pick(people)
        const op = makeOp(rng.pick(KINDS), read(person.store.spaceDoc), rng)
        if (op) run(world, person, op)
        if (rng.chance(0.5)) continue
        for (const one of people) await send(note, one)
        await mended(note)
        for (const one of people) one.store.close()
        people = await Promise.all(people.map((one) => open(note, one.name)))
      }
      for (const one of people) await send(note, one)
      await mended(note)
      const whole = plain(await loaded(note))
      for (const one of people) {
        Y.applyUpdate(one.store.spaceDoc, await diff(note, Y.encodeStateVector(one.store.spaceDoc)), "sync")
        expect(plain(one.store.spaceDoc), `seed ${seed}, round ${round}`).toEqual(whole)
        one.store.close()
      }
      note.release()
      await live.close()
      expect(plain(onDisk(db, id)), `seed ${seed}, round ${round}`).toEqual(whole)
    }
  }, 120_000)
})
