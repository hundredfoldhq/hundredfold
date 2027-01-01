import { deserialize, serialize } from "node:v8"
import { beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { ChangeRecorder, type ChangeRecord } from "../changes.js"
import { idsIn, spanIds, unitKey } from "../change-values.js"
import { blocksIn, pack, traceOf, unpack } from "../record-codec.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { KINDS, makeOp, random, seedOps } from "./note-random.js"
import { closeWorld, openWorld, read, receive, recording, run } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => { library = await loadBlockSuite() })

/** The record of what `work` does to `doc`. */
function recorded(doc: Y.Doc, work: () => void): ChangeRecord {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction): void => recorder.add(tr)
  doc.on("afterTransaction", listen)
  work()
  doc.off("afterTransaction", listen)
  return recorder.close()
}

/** Each id once, in no order. */
const ids = (list: [number, number][]): string[] => [...new Set(list.map(unitKey))].sort()

/** What a record took out, replaced or removed, by the ids in it. */
const taken = ({ steps }: ChangeRecord): [number, number][] =>
  steps.flatMap(({ cuts, removed, values }) => [
    ...cuts.flatMap(({ kind, runs }) => idsIn({ kind, runs })),
    ...removed.flatMap(({ snap }) => idsIn(snap)),
    ...values.flatMap(({ before }) => (before ? idsIn(before) : [])),
  ])

const puts = ({ steps }: ChangeRecord): string[] => ids(steps.flatMap((step) => spanIds(step.puts)))

const elements = ({ steps }: ChangeRecord): string[] =>
  steps.flatMap((step) => step.values).filter((value) => value.path[1] === "prop:elements").map((value) => value.key)

/** A trace says of a change all that its record does, of what is read from an old one. */
function expectTraced(record: ChangeRecord): void {
  const trace = traceOf(record)
  expect(puts(trace)).toEqual(puts(record))
  // A nested value's own ids are in the runs of what held it, which a trace keeps flat.
  expect(ids(taken(trace))).toEqual(ids(taken(record)))
  expect([trace.copies, trace.replaced, trace.gone, trace.carried, trace.stated])
    .toEqual([record.copies, record.replaced, record.gone, record.carried, record.stated])
}

describe("keeping a record", () => {
  it("gives back every value as it was, to the byte", () => {
    const doc = new Y.Doc()
    const block = new Y.Map<unknown>([["prop:text", new Y.Text("words")]])
    doc.getMap("blocks").set("a", block)
    block.set("prop:odd", undefined)
    block.set("prop:number", -0)
    const record = recorded(doc, () => doc.transact(() => {
      block.set("prop:odd", [NaN, Infinity, -Infinity, -0, undefined, { "": null, u: undefined }])
      block.set("prop:number", NaN)
      ;(block.get("prop:text") as Y.Text).delete(0, 2)
    }))
    const { data, size } = pack(record)
    const back = unpack(data)!
    // Read back once on both sides: an array as it was built and one as it was read are written differently, values alike.
    expect(serialize(back).equals(serialize(deserialize(serialize(record))))).toBe(true)
    expect(size).toBe(serialize(record).length)
    expect(back).toStrictEqual(record)
  })

  it("answers with nothing for a shape it does not know, and for bytes that are not one", () => {
    const { data } = pack({ version: 1 })
    expect(unpack(Uint8Array.of(2, ...data.subarray(1)))).toBeUndefined()
    expect(unpack(data.subarray(0, data.length - 1))).toBeUndefined()
    expect(unpack(Uint8Array.of())).toBeUndefined()
  })
})

describe("the trace of a record", () => {
  it("says who typed which ids, what was taken out and where copies went", () => {
    let records = 0
    for (let seed = 1; seed <= 300; seed++) {
      const rng = random(seed)
      const world = openWorld(library, seedOps(rng), seed)
      for (let i = 0; i < 6; i++) {
        const person = rng.pick(world.people)
        receive(world, person)
        const op = makeOp(rng.pick(KINDS), read(world.server), rng)
        if (!op) continue
        const record = recording(world, person, () => run(world, person, op))
        expectTraced(record)
        records += record.steps.length ? 1 : 0
      }
      closeWorld(world)
    }
    expect(records).toBeGreaterThan(1000)
  }, 120_000)

  it("keeps which elements were drawn, and none of the words", () => {
    const doc = new Y.Doc()
    const value = new Y.Map<unknown>()
    const surface = new Y.Map<unknown>([["prop:elements", new Y.Map([["type", "$blocksuite:internal:native$"], ["value", value]])]])
    const block = new Y.Map<unknown>([["prop:text", new Y.Text("SECRET words")]])
    doc.getMap("blocks").set("s", surface)
    doc.getMap("blocks").set("a", block)
    const record = recorded(doc, () => {
      value.set("shape1", new Y.Map([["text", new Y.Text("SECRET label")]]))
      ;(block.get("prop:text") as Y.Text).delete(0, 7)
      block.set("prop:note", "SECRET value")
      block.set("prop:note", "other")
    })
    const trace = traceOf(record)
    expectTraced(record)
    expect(elements(trace)).toEqual(["shape1"])
    expect(serialize(record).toString("latin1")).toContain("SECRET")
    expect(serialize(trace).toString("latin1")).not.toContain("SECRET")
    expect(blocksIn(record).sort()).toEqual(["a", "s"])
  })
})
