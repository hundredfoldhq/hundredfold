/**
 * Writing what a version held back into a note. HUNDREDFOLD_NOTES_RESTORE_ROUNDS sets how many random rounds run, and
 * HUNDREDFOLD_NOTES_RESTORE_SEED replays one, by the seed a failure printed.
 */
import { beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { ChangeRecorder, findBreaks, undoChange, type ChangeRecord } from "../changes.js"
import { live, plain, snapshot } from "../change-values.js"
import { Engine } from "../helper-engine.js"
import { compress } from "../helper-history.js"
import type { ToHelper } from "../helper-protocol.js"
import { MOST_RESTORED, restoreState, TooMuchToRestore } from "../restore.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { addParagraph, writeStart } from "./live-world.js"
import { KINDS, makeOp, random, seedOps, type Random } from "./note-random.js"
import { closeWorld, openWorld, read, receive, run, type World } from "./note-world.js"

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_RESTORE_ROUNDS ?? 100)
const SEED = process.env.HUNDREDFOLD_NOTES_RESTORE_SEED

let library: BlockSuite
beforeAll(async () => { library = await loadBlockSuite() })

/** The content of the note, formatting and all, without any ids. */
const content = (doc: Y.Doc): unknown => plain(snapshot(doc.getMap("blocks"), live))

function edit(world: World, rng: Random, count: number): void {
  for (let i = 0; i < count; i++) {
    const op = makeOp(rng.pick(KINDS), read(world.server), rng)
    const person = rng.pick(world.people)
    receive(world, person)
    if (op) run(world, person, op)
  }
}

/** Restores as the gateway does: in one transaction, recorded with the copies the restore states. */
function restore(doc: Y.Doc, state: Uint8Array): ChangeRecord {
  const stated: ReturnType<typeof restoreState> = { copies: [], replaced: [] }
  const recorder = new ChangeRecorder(stated)
  const listen = (tr: Y.Transaction): void => { if (tr.origin === "restore") recorder.add(tr) }
  doc.on("afterTransaction", listen)
  doc.transact(() => {
    const made = restoreState(doc, state)
    stated.copies.push(...made.copies)
  }, "restore")
  doc.off("afterTransaction", listen)
  return structuredClone(recorder.close())
}

function round(seed: number): void {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  edit(world, rng, rng.below(4))
  const state = Y.encodeStateAsUpdate(world.server)
  const then = content(world.server)
  edit(world, rng, 1 + rng.below(8))
  const before = content(world.server)

  const record = restore(world.server, state)
  expect(content(world.server), "as the version had it").toEqual(then)
  expect(findBreaks(world.server), "a sound tree").toEqual([])

  const { left } = undoChange(world.server, record, [], {})
  expect(left, "nothing left").toEqual([])
  expect(content(world.server), "as it was before the restore").toEqual(before)
  closeWorld(world)
}

/** A note's blocks by hand, to say exactly what is in them. */
function note(build: (blocks: Y.Map<Y.Map<unknown>>) => void): Y.Doc {
  const doc = new Y.Doc()
  const blocks = doc.getMap<Y.Map<unknown>>("blocks")
  doc.transact(() => build(blocks))
  return doc
}

const block = (values: Record<string, unknown>): Y.Map<unknown> => new Y.Map(Object.entries(values))

const textOf = (doc: Y.Doc, id: string): Y.Text => doc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text") as Y.Text

describe("writing a version back into a note", () => {
  it("leaves it holding what the version held, and can be undone", () => {
    const first = SEED ? Number(SEED) : 1
    for (let seed = first; seed < first + (SEED ? 1 : ROUNDS); seed++) {
      try {
        round(seed)
      } catch (error) {
        throw new Error(`Seed ${seed}: ${String(error)}`, { cause: error })
      }
    }
  }, 120_000)

  it("leaves what both have where it is, and states what it writes again as a copy", () => {
    const doc = note((blocks) => blocks.set("a", block({ "prop:text": new Y.Text("one two three") })))
    const state = Y.encodeStateAsUpdate(doc)
    const text = textOf(doc, "a")
    text.delete(4, 4)
    text.insert(text.length, "!")
    const kept = Y.createRelativePositionFromTypeIndex(text, 2)

    const { copies } = doc.transact(() => restoreState(doc, state))

    expect(textOf(doc, "a")).toBe(text)
    expect(text.toString()).toBe("one two three")
    expect(Y.createAbsolutePositionFromRelativePosition(kept, doc)?.index).toBe(2)
    expect(copies.reduce((sum, [, , , , length]) => sum + length, 0)).toBe(4)
  })

  it("brings back values, lists, nested types and formatting", () => {
    const doc = note((blocks) => blocks.set("a", block({
      "prop:text": new Y.Text(), "prop:number": Infinity, "prop:none": undefined, "prop:flag": { deep: [1, NaN, -0] },
      "prop:cells": new Y.Map([["row", new Y.Map([["column", new Y.Text("cell")]])]]),
      "prop:views": Y.Array.from([new Y.Map([["name", "first"]]), "plain", new Y.Map([["name", "last"]])]),
    })))
    textOf(doc, "a").insert(0, "bold link", { bold: true, link: "https://example.com" })
    textOf(doc, "a").insertEmbed(4, { mention: "someone" })
    const state = Y.encodeStateAsUpdate(doc)
    const then = content(doc)
    const held = doc.getMap<Y.Map<unknown>>("blocks").get("a")!
    textOf(doc, "a").format(0, 4, { bold: null, italic: true })
    textOf(doc, "a").delete(3, 4)
    held.set("prop:number", 4)
    held.delete("prop:none")
    held.set("prop:flag", "other")
    held.set("prop:more", true)
    held.set("prop:cells", new Y.Text("not a map any more"))
    const views = held.get("prop:views") as Y.Array<unknown>
    ;(views.get(0) as Y.Map<unknown>).set("name", "changed")
    views.delete(1, 2)
    views.insert(0, ["new"])
    const before = content(doc)

    const record = restore(doc, state)
    expect(content(doc)).toEqual(then)

    undoChange(doc, record, [], {})
    expect(content(doc)).toEqual(before)
  })

  it("writes back a removed block with every embed it held, and the undo of that takes it out again", () => {
    const doc = note((blocks) => blocks.set("a", block({ "prop:text": new Y.Text() })))
    textOf(doc, "a").insert(0, "wxyz")
    textOf(doc, "a").format(0, 2, { bold: true })
    textOf(doc, "a").insertEmbed(3, { n: 1 })
    textOf(doc, "a").insertEmbed(4, { n: 2 })
    const state = Y.encodeStateAsUpdate(doc)
    const then = content(doc)
    doc.getMap("blocks").delete("a")
    const before = content(doc)

    const record = restore(doc, state)
    expect(content(doc)).toEqual(then)

    const undone = undoChange(doc, record, [], {})
    expect(content(doc)).toEqual(before)
    undoChange(doc, undone.record, [], {})
    expect(content(doc)).toEqual(then)
  })
})

it("holds the note and the version to a limit, and writes nothing past it", () => {
  const doc = new Y.Doc()
  writeStart(doc)
  doc.transact(() => addParagraph(doc, "p", "one two"))
  textOf(doc, "p").format(0, 7, { bold: true })
  const version = Y.encodeStateAsUpdate(doc)
  const most = MOST_RESTORED.marks
  MOST_RESTORED.marks = 5
  try {
    textOf(doc, "p").format(0, 7, { italic: true })
    doc.transact(() => restoreState(doc, version))
    expect(textOf(doc, "p").toDelta()).toEqual([{ insert: "one two", attributes: { bold: true } }])
    textOf(doc, "p").delete(0, 7)
    const had = Y.encodeStateAsUpdate(doc)
    expect(() => doc.transact(() => restoreState(doc, version))).toThrow(TooMuchToRestore)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(had)
  } finally {
    MOST_RESTORED.marks = most
  }
})

it("puts back a large version through the helper", { timeout: 120_000 }, () => {
  const doc = new Y.Doc()
  writeStart(doc)
  doc.transact(() => addParagraph(doc, "p", ""))
  // Typed from the end backwards, so that every character is stated as a copy of its own.
  doc.transact(() => {
    for (let i = 0; i < 160_000; i++) textOf(doc, "p").insert(0, "a")
    textOf(doc, "p").format(0, 160_000, { bold: true })
  })
  const version = compress(Y.encodeStateAsUpdate(doc))
  textOf(doc, "p").delete(0, 160_000)
  const engine = new Engine(() => {})
  const ask = (id: number, message: object) =>
    engine.answer(id, { note: "n", traces: [], change: "c", words: false, ...message } as unknown as ToHelper)
  ask(1, { kind: "load", parts: [Y.encodeStateAsUpdate(doc)] })
  const answer = ask(2, { kind: "restore", by: { person: "user:1" }, state: version })
  expect(answer).toMatchObject({ result: { made: expect.any(Array) } })
})
