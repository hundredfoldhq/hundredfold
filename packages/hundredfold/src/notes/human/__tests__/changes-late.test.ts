/**
 * A change that takes out words its sender had not seen: what the record is told of them, and what undo then does.
 * The step that puts the words beside their copies is stood in for by a few lines here.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { ChangeRecorder, findBreaks, undoChange, type ChangeRecord } from "../changes.js"
import type { Copy, UnitId } from "../change-types.js"
import { loadBlockSuite, type BlockSuite, type Store } from "./blocksuite.js"
import type { Op } from "./note-model.js"
import { marksIn } from "./live-world.js"
import { asOne, closeWorld, openWorld, receive, recording, run, type Person, type World } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

interface Scene {
  world: World
  history: ChangeRecord[]
  agent: Person
  ben: Person
  cam: Person
}

const paragraphs = (texts: Record<string, string>): Op[] =>
  Object.entries(texts).map(([id, text], index) => ({ kind: "add", id, parent: "note", index, flavour: "affine:paragraph", text }))

function scene(texts: Record<string, string> = { b0: "above ", b1: "hello", b2: "other" }): Scene {
  const world = openWorld(library, paragraphs(texts))
  const [agent, ben, cam] = world.people
  cam.offline = true
  return { world, history: [], agent, ben, cam }
}

const stored = (record: ChangeRecord): ChangeRecord => JSON.parse(JSON.stringify(record)) as ChangeRecord
const textIn = (s: Scene, id: string): Y.Text =>
  s.world.server.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text") as Y.Text

/** Every character in the text of block `id`, with its id, the erased ones left out. */
function charsIn(s: Scene, id: string): { id: UnitId; char: string }[] {
  const chars: { id: UnitId; char: string }[] = []
  for (let item = textIn(s, id)._start; item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue
    const { client, clock } = item.id
    chars.push(...[...item.content.str].map((char, i) => ({ id: [client, clock + i] as UnitId, char })))
  }
  return chars
}

/** What `person` types at `at`, as a change of theirs. */
function typed(s: Scene, person: Person, at: number, text: string): number {
  s.history.push(recording(s.world, person, () => run(s.world, person, { kind: "type", id: "b1", at, text })))
  return s.history.length - 1
}

/** Stands in for the forwarding step: writes `words` at the end of `target`, and answers with the copies it made. */
function forward(s: Scene, target: string, words: { id: UnitId; char: string }[]): { record: ChangeRecord; copies: Copy[] } {
  const copies: Copy[] = []
  const recorder = new ChangeRecorder({ copies, replaced: [] })
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "forward") recorder.add(tr)
  }
  s.world.server.on("afterTransaction", listen)
  const text = textIn(s, target)
  const from = text.length
  s.world.server.transact(() => text.insert(from, words.map((word) => word.char).join("")), "forward")
  s.world.server.off("afterTransaction", listen)
  charsIn(s, target)
    .slice(from)
    .forEach((made, i) => copies.push([...words[i].id, ...made.id, 1]))
  return { record: stored(recorder.close()), copies }
}

/**
 * Cam's offline work arrives and the words in `unseen` are forwarded to `target`, while the record of the arriving
 * change is still being made, as a live note does it. Answers with where that record stands in the history.
 */
function arrive(s: Scene, target: string, unseen: { id: UnitId; char: string }[]): number {
  const recorder = new ChangeRecorder()
  const ids = new Set(unseen.map(({ id }) => `${id[0]}:${id[1]}`))
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "cam") recorder.add(tr, { oneAction: true, unseen: ids })
  }
  s.world.server.on("afterTransaction", listen)
  for (const update of s.cam.held.splice(0)) Y.applyUpdate(s.world.server, update, "cam")
  const done = forward(s, target, unseen)
  recorder.complete({ copies: done.copies })
  const own = stored(recorder.close())
  s.world.server.off("afterTransaction", listen)
  s.history.push(own, done.record)
  return s.history.length - 2
}

function undo(s: Scene, index: number): number {
  const done = undoChange(s.world.server, s.history[index], s.history.slice(index + 1), {})
  s.history.push(stored(done.record))
  expect(findBreaks(s.world.server)).toEqual([])
  return s.history.length - 1
}

const all = (s: Scene): string =>
  [...s.world.server.getMap<Y.Map<unknown>>("blocks").values()].map((block) => String(block.get("prop:text") ?? "")).join("|")

/** How often each of `words` stands in the note. */
const counts = (s: Scene, words: string): number[] => [...words].map((c) => all(s).split(c).length - 1)

const camDoes = (s: Scene, work: (store: Store) => void): void => asOne(s.world, s.cam, () => work(s.cam.store))
const block = (store: Store, id: string) => (store.getBlock(id) as { model: never }).model as import("./blocksuite.js").Model

const turn: Op = { kind: "turn", id: "b1", newId: "t" }

const replacements: [string, (s: Scene) => void, string][] = [
  ["a change of kind", (s) => run(s.world, s.cam, turn), "t"],
  ["a join", (s) => run(s.world, s.cam, { kind: "join", id: "b1" }), "b0"],
  [
    "a selection over two blocks deleted",
    (s) =>
      camDoes(s, (store) => {
        const [first, second] = [block(store, "b0"), block(store, "b1")]
        first.text!.delete(3, 3)
        second.text!.delete(0, 2)
        first.text!.join(second.text!)
        store.deleteBlock(second)
      }),
    "b0",
  ],
]

/** Ben's words, typed where cam has not seen them, then cam's replacement, the words forwarded. */
function late(replace: (s: Scene) => void, target: string) {
  const s = scene()
  const typing = typed(s, s.ben, 5, "XYZ")
  replace(s)
  const replacement = arrive(s, target, charsIn(s, "b1").slice(5))
  expect(counts(s, "XYZ")).toEqual([1, 1, 1])
  return { s, typing, replacement }
}

describe.each(replacements)("words forwarded past %s", (_name, replace, target) => {
  it("stand once when the replacement is undone, and once when that is undone", () => {
    const { s, replacement } = late(replace, target)
    const undone = undo(s, replacement)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    undo(s, undone)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    closeWorld(s.world)
  })

  it("stay away when their typist undoes typing them and the replacement is undone, and through redoing each", () => {
    const { s, typing, replacement } = late(replace, target)
    const noTyping = undo(s, typing)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    const noReplacement = undo(s, replacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noReplacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    closeWorld(s.world)
  })

  it("go when their typist undoes typing them after the replacement was undone, and come back through redoing", () => {
    const { s, typing, replacement } = late(replace, target)
    const noReplacement = undo(s, replacement)
    const noTyping = undo(s, typing)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    undo(s, noReplacement)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    closeWorld(s.world)
  })
})

describe("words forwarded past a replacement", () => {
  it("of two people stand once each through undo and redo", () => {
    const s = scene()
    typed(s, s.agent, 0, "QR")
    typed(s, s.ben, 5, "XYZ")
    run(s.world, s.cam, turn)
    const chars = charsIn(s, "b1")
    const replacement = arrive(s, "t", [...chars.slice(0, 2), ...chars.slice(7)])
    const undone = undo(s, replacement)
    expect(counts(s, "QRXYZ")).toEqual([1, 1, 1, 1, 1])
    undo(s, undone)
    expect(counts(s, "QRXYZ")).toEqual([1, 1, 1, 1, 1])
    closeWorld(s.world)
  })

  it("stay when the replacement is in the middle of a longer change, which goes", () => {
    const s = scene()
    typed(s, s.ben, 5, "XYZ")
    s.cam.offline = false
    const recorder = new ChangeRecorder()
    let unseen: Set<string> | undefined
    const listen = (tr: Y.Transaction) => {
      if (tr.origin === "cam") recorder.add(tr, { oneAction: true, unseen })
    }
    s.world.server.on("afterTransaction", listen)
    run(s.world, s.cam, { kind: "type", id: "b2", at: 0, text: "C" })
    s.cam.offline = true
    run(s.world, s.cam, turn)
    const late = charsIn(s, "b1").slice(5)
    unseen = new Set(late.map(({ id }) => `${id[0]}:${id[1]}`))
    for (const update of s.cam.held.splice(0)) Y.applyUpdate(s.world.server, update, "cam")
    const done = forward(s, "t", late)
    recorder.complete({ copies: done.copies })
    unseen = undefined
    s.cam.offline = false
    run(s.world, s.cam, { kind: "type", id: "b2", at: 0, text: "D" })
    s.world.server.off("afterTransaction", listen)
    s.history.push(stored(recorder.close()), done.record)
    const at = s.history.length - 2
    expect(counts(s, "CDXYZ")).toEqual([1, 1, 1, 1, 1])
    const undone = undo(s, at)
    expect(counts(s, "CDXYZ")).toEqual([0, 0, 1, 1, 1])
    undo(s, undone)
    expect(counts(s, "CDXYZ")).toEqual([1, 1, 1, 1, 1])
    closeWorld(s.world)
  })

  it("leaves out how the note was before once copies are told of, and not for the order of ids alone", () => {
    const s = scene()
    const recorder = new ChangeRecorder()
    s.world.server.once("afterTransaction", (tr: Y.Transaction) => recorder.add(tr))
    s.world.server.transact(() => textIn(s, "b2").insert(0, "C"))
    recorder.complete({ gone: [{ block: "b1", path: ["prop:text"], text: [1, 1], order: [[1, 2, 3]] }] })
    expect(recorder.record().before).toBeDefined()
    recorder.complete({ copies: [[1, 2, 3, 4, 1]] })
    expect(recorder.close().before).toBeUndefined()
    closeWorld(s.world)
  })

  it("keeps a record that was only told what was found out, and does not call it stated", () => {
    const recorder = new ChangeRecorder()
    recorder.complete({ gone: [{ block: "b1", path: ["prop:text"], text: [1, 1], order: [[1, 2, 3]] }] })
    const record = recorder.close()
    expect(record.gone).toHaveLength(1)
    expect(record.steps).toEqual([])
    expect(record.stated).toBeUndefined()
    expect(() => recorder.complete({})).toThrow()
  })
})

/** What a list of spans names, id by id. */
const named = (spans: [number, number, number][]): UnitId[] =>
  spans.flatMap(([client, clock, length]) => Array.from({ length }, (_, i): UnitId => [client, clock + i]))

/** Cam's offline work arrives with `unseen` not seen by cam, and nothing forwarded: the record of it alone. */
function arriving(s: Scene, unseen: { id: UnitId }[]): ChangeRecord {
  const recorder = new ChangeRecorder()
  const ids = new Set(unseen.map(({ id }) => `${id[0]}:${id[1]}`))
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "cam") recorder.add(tr, { oneAction: true, unseen: ids })
  }
  s.world.server.on("afterTransaction", listen)
  for (const update of s.cam.held.splice(0)) Y.applyUpdate(s.world.server, update, "cam")
  s.world.server.off("afterTransaction", listen)
  return stored(recorder.close())
}

/** Whether the record's copies take each of `from`, in order, to the characters of block `id` that spell them. */
function copiedInto(s: Scene, record: ChangeRecord, from: { id: UnitId; char: string }[], id: string): boolean {
  const to = new Map<string, string>()
  for (const [client, clock, toClient, toClock, length] of record.copies) {
    for (let i = 0; i < length; i++) to.set(`${client}:${clock + i}`, `${toClient}:${toClock + i}`)
  }
  const there = new Map(charsIn(s, id).map((one) => [`${one.id[0]}:${one.id[1]}`, one.char]))
  return from.every((one) => there.get(to.get(`${one.id[0]}:${one.id[1]}`) ?? "") === one.char)
}

describe("what the record of a change keeps, made without words its writer had not seen", () => {
  it("is the same replacement for a change of kind as if they were not there", () => {
    const s = scene()
    typed(s, s.ben, 5, "XYZ")
    const chars = charsIn(s, "b1")
    run(s.world, s.cam, turn)
    const record = arriving(s, chars.slice(5))
    expect(record.replaced).toEqual([["b1", "t"]])
    expect(copiedInto(s, record, chars.slice(0, 5), "t")).toBe(true)
    closeWorld(s.world)
  })

  it("has the copies of a join whose words stand in front of them", () => {
    const s = scene()
    // Of two writing at one place the lower id goes first: the joined text, and then the late words.
    s.cam.store.spaceDoc.clientID = 1000
    s.ben.store.spaceDoc.clientID = 2000
    s.history.push(recording(s.world, s.ben, () => run(s.world, s.ben, { kind: "type", id: "b0", at: 6, text: "XYZ" })))
    const chars = charsIn(s, "b1")
    const late = charsIn(s, "b0").slice(6)
    run(s.world, s.cam, { kind: "join", id: "b1" })
    const record = arriving(s, late)
    expect(all(s)).toContain("above helloXYZ")
    expect(copiedInto(s, record, chars, "b0")).toBe(true)
    closeWorld(s.world)
  })

  it("lists the ids of a removed text in their order, the erased ones marked", () => {
    const s = scene()
    typed(s, s.ben, 5, "XYZ")
    const chars = charsIn(s, "b1")
    s.cam.offline = false
    receive(s.world, s.cam)
    run(s.world, s.cam, { kind: "type", id: "b2", at: 0, text: "C" })
    camDoes(s, (store) => block(store, "b1").text!.delete(1, 2))
    s.cam.offline = true
    run(s.world, s.cam, turn)
    const record = arriving(s, [])
    const gone = record.gone!.find((one) => one.block === "b1")!
    expect(gone.path).toEqual(["prop:text"])
    const order = named(gone.order)
    expect(order).toEqual(chars.map((one) => one.id))
    const erased = (gone.erased ?? []).flatMap(([at, length]) => order.slice(at, at + length))
    expect(erased).toEqual(chars.slice(1, 3).map((one) => one.id))
    closeWorld(s.world)
  })
})

describe("words forwarded past a join that the same change goes on to move", () => {
  const five = { p1: "one ", p2: "two ", p3: "three ", p4: "four ", p5: "five" }
  const note = (s: Scene): Record<string, string> =>
    Object.fromEntries(Object.keys(five).map((id) => {
      const text = s.world.server.getMap<Y.Map<unknown>>("blocks").get(id)?.get("prop:text")
      return [id, String(text ?? "")]
    }))

  // The removal comes after the words were seen, so redoing it takes them out again.
  it.each([
    ["joins", [{ kind: "join", id: "p4" }, { kind: "join", id: "p3" }, { kind: "join", id: "p2" }], 1],
    ["two joins and a removal", [{ kind: "join", id: "p4" }, { kind: "join", id: "p3" }, { kind: "delete", id: "p2" }], 0],
  ] as [string, Op[], number][])("stand once after the whole change is undone: %s", (_name, then, redone) => {
    const s = scene(five)
    s.history.push(recording(s.world, s.ben, () => run(s.world, s.ben, { kind: "type", id: "p5", at: 4, text: "XYZ" })))
    const late = charsIn(s, "p5").slice(4)
    let unseen: Set<string> | undefined = new Set(late.map(({ id }) => `${id[0]}:${id[1]}`))
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction) => {
      if (tr.origin === "cam") recorder.add(tr, { oneAction: true, unseen })
    }
    s.world.server.on("afterTransaction", listen)
    run(s.world, s.cam, { kind: "join", id: "p5" })
    for (const update of s.cam.held.splice(0)) Y.applyUpdate(s.world.server, update, "cam")
    const done = forward(s, "p4", late)
    recorder.complete({ copies: done.copies })
    unseen = undefined
    s.cam.offline = false
    receive(s.world, s.cam)
    for (const op of then) run(s.world, s.cam, op)
    s.world.server.off("afterTransaction", listen)
    s.history.push(stored(recorder.close()), done.record)
    const at = s.history.length - 2
    const undone = undo(s, at)
    expect(note(s)).toEqual({ ...five, p5: "fiveXYZ" })
    undo(s, undone)
    expect(counts(s, "XYZ")).toEqual([redone, redone, redone])
    closeWorld(s.world)
  })
})

describe("a mark named like something every object has", () => {
  const names = ["constructor", "toString", "__proto__"]

  /** What ben does to the text of b1, as a change of theirs. A computed key is the object's own, whatever its name. */
  function changed(s: Scene, work: (text: Y.Text) => void): ChangeRecord {
    s.history.push(recording(s.world, s.ben, () => s.ben.store.spaceDoc.transact(() => {
      work(s.ben.store.spaceDoc.getMap<Y.Map<unknown>>("blocks").get("b1")!.get("prop:text") as Y.Text)
    })))
    return stored(s.history.at(-1)!)
  }
  const undone = (s: Scene, record: ChangeRecord): ChangeRecord =>
    stored(undoChange(s.world.server, record, [], {}).record)
  const read = (s: Scene): string[] => marksIn(textIn(s, "b1"))

  it.each(names)("is recorded, undone and redone as any other: %s", (key) => {
    const s = scene()
    const record = changed(s, (text) => text.format(0, 3, { [key]: 1 }))
    const made = read(s)
    expect(made.slice(2, 4)).toEqual([`l[${key}=1]`, "l"])
    expect(record.steps.flatMap((step) => step.marks).map(({ key, before, after }) => [key, before, after]))
      .toEqual([[key, null, 1]])
    const back = undone(s, record)
    expect(read(s)).toEqual([..."hello"])
    undone(s, back)
    expect(read(s)).toEqual(made)
    closeWorld(s.world)
  })

  it.each(names)("is noted where undoing a move takes it off what was moved: %s", (key) => {
    const s = scene()
    s.history.push(recording(s.world, s.ben, () => {
      run(s.world, s.ben, { kind: "split", id: "b1", at: 2, newId: "t" })
      const text = s.ben.store.spaceDoc.getMap<Y.Map<unknown>>("blocks").get("t")!.get("prop:text") as Y.Text
      text.format(0, 3, { [key]: 1 })
    }))
    // Somebody else has written there since, so the undo goes by what is in the note and not by the record alone.
    typed(s, s.agent, 0, "Q")
    const back = stored(undoChange(s.world.server, stored(s.history[0]), [stored(s.history[1])], {}).record)
    expect(read(s)).toEqual([..."Qhello"])
    // The copy taken out had the mark and what came back has not, which the undo's record has to say in full.
    expect(back.steps.flatMap((step) => step.marks).map(({ key, before, after }) => [key, before, after]))
      .toContainEqual([key, 1, null])
    closeWorld(s.world)
  })

  it.each(names)("is put back where the change took it off, with somebody else's typing kept: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(0, 3, { [key]: 1 }))
    const made = read(s)
    receive(s.world, s.ben)
    const record = changed(s, (text) => text.format(0, 3, { [key]: null }))
    // Somebody else has written there since, so the undo goes by what is in the note and not by the record alone.
    typed(s, s.agent, 0, "Q")
    const done = undoChange(s.world.server, record, [stored(s.history.at(-1)!)], {})
    expect(read(s)).toEqual(["Q", ...made])
    expect(done.left).toEqual([])
    closeWorld(s.world)
  })

  it.each(names)("stays on those words alone where their whole block comes back: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(0, 3, { [key]: 1 }))
    const made = read(s)
    receive(s.world, s.ben)
    s.history.push(recording(s.world, s.ben, () => s.ben.store.deleteBlock(s.ben.store.getBlock("b1")!.model)))
    undone(s, stored(s.history.at(-1)!))
    expect(read(s)).toEqual(made)
    closeWorld(s.world)
  })

  it.each(names)("stays under other formatting that is put on and undone: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(1, 2, { [key]: 1 }))
    const made = read(s)
    receive(s.world, s.ben)
    const record = changed(s, (text) => text.format(0, 5, { bold: true }))
    typed(s, s.agent, 0, "Q")
    undoChange(s.world.server, record, [stored(s.history.at(-1)!)], {})
    // The letter typed at the front is its typist's, bold as they had it, and stays so.
    expect(read(s)).toEqual(["Q[bold=true]", ...made])
    closeWorld(s.world)
  })

  it.each(names)("put on inside one's formatting by somebody else stays when that is undone: %s", (key) => {
    const s = scene()
    const record = changed(s, (text) => text.format(0, 5, { bold: true }))
    s.history.push(recording(s.world, s.agent, () => s.agent.store.spaceDoc.transact(() => {
      const text = s.agent.store.spaceDoc.getMap<Y.Map<unknown>>("blocks").get("b1")!.get("prop:text") as Y.Text
      text.format(1, 2, { [key]: 1 })
    })))
    undoChange(s.world.server, record, [stored(s.history.at(-1)!)], {})
    expect(read(s)).toEqual(["h", `e[${key}=1]`, `l[${key}=1]`, "l", "o"])
    closeWorld(s.world)
  })

  it.each(names)("does not spread to words that undo brings back beside it: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(0, 2, { [key]: 1 }))
    const made = read(s)
    receive(s.world, s.ben)
    const record = changed(s, (text) => text.delete(2, 1))
    typed(s, s.agent, 4, "Q")
    undoChange(s.world.server, record, [stored(s.history.at(-1)!)], {})
    // The agent had not seen the letter go, and typed in front of the last one.
    expect(read(s)).toEqual([...made.slice(0, -1), "Q", made.at(-1)])
    closeWorld(s.world)
  })

  it.each(names)("stays where undo takes other formatting off around it: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(1, 2, { [key]: 1 }))
    const made = read(s)
    // Put on around the other mark, which stays where it is.
    const record = changed(s, (text) => text.format(0, 5, Object.assign(Object.create(null) as object, { bold: true })))
    undone(s, record)
    expect(read(s)).toEqual(made)
    closeWorld(s.world)
  })

  it.each(names)("comes back on words that undo brings back: %s", (key) => {
    const s = scene()
    changed(s, (text) => text.format(0, 3, { [key]: 1 }))
    const made = read(s)
    const record = changed(s, (text) => text.delete(1, 3))
    const back = undone(s, record)
    expect(read(s)).toEqual(made)
    undone(s, back)
    expect(read(s)).toEqual([`h[${key}=1]`, "o"])
    closeWorld(s.world)
  })
})
