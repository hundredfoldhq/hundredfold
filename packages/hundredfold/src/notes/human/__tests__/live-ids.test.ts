/**
 * No way of writing to a note puts a block or canvas element in it under an id that is not plain, or gives the places
 * that hold ids another shape. Every case goes through the live note, as a page's update or as code's write.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { type LiveNote, type LiveNotes } from "../live.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, AGENT, blocks, children, elements, onDisk, Page, PERSON, plain, loaded, textOf, writeStart, yes, stateVector,
} from "./live-world.js"
import { random } from "./note-random.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes

beforeAll(() => {
  db = initDb()
  live = testNotes(db)
})
afterAll(async () => {
  await live.close()
  __closeDbForTest()
})

async function fresh(): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  return { id, note, page: await Page.open(note) }
}

const BAD = "not plain"

const element = (id: string): Y.Map<unknown> => new Y.Map<unknown>([["id", id], ["type", "shape"]])

/** A value is made afresh for each document: a shared type goes into one only. */
type Make = () => unknown

const canvas = (id: string, type: string, key: string, value: Make) => (doc: Y.Doc): void =>
  void elements(doc).set(id, new Y.Map<unknown>([["id", id], ["type", type], [key, value()]]))

const setting = (flavour: string, key: string, value: Make) => (doc: Y.Doc): void =>
  void addBlock(doc, "holder", flavour, "note", { [key]: value() })

const link = (params: unknown) => (doc: Y.Doc): void =>
  textOf(doc, "first").insert(0, "see", { reference: { type: "LinkedPage", pageId: "other", params } })

const map = (entries: Record<string, unknown>): Y.Map<unknown> => new Y.Map(Object.entries(entries))

/** Each is one thing a page might send. */
const HOSTILE: Record<string, (doc: Y.Doc) => void> = {
  "a block under a bad id": (doc) => void addBlock(doc, BAD, "affine:paragraph"),
  "a block under an empty id": (doc) => void addBlock(doc, "", "affine:paragraph"),
  "a block that says another id than its own": (doc) => void blocks(doc).get("first")!.set("sys:id", "other"),
  "a bad id in an existing list": (doc) => children(doc, "note").push([BAD]),
  "a bad id in front of an existing list": (doc) => children(doc, "note").insert(0, [BAD]),
  "a number in a list": (doc) => children(doc, "note").push([7 as unknown as string]),
  "a list inside a list": (doc) => children(doc, "note").push([new Y.Array() as unknown as string]),
  "a list that is plain data": (doc) => void blocks(doc).get("note")!.set("sys:children", [BAD]),
  "a list that is a text": (doc) => void blocks(doc).get("note")!.set("sys:children", new Y.Text(BAD)),
  "a new block whose list holds a bad id": (doc) => {
    const list = new Y.Array<string>()
    list.push([BAD])
    blocks(doc).set("new", new Y.Map<unknown>([["sys:id", "new"], ["sys:children", list]]))
  },
  "a block that is plain data": (doc) => void blocks(doc).set("new", { "sys:id": "new", "sys:children": [BAD] } as never),
  "a block that is a list": (doc) => void blocks(doc).set("new", new Y.Array() as never),
  "a block under __proto__": (doc) => void addBlock(doc, "__proto__", "affine:paragraph"),
  "a kind that cannot be read as words": (doc) =>
    void blocks(doc).get("first")!.set("sys:flavour", { toString: 1 }),
  "a kind that is a text": (doc) => void blocks(doc).get("first")!.set("sys:flavour", new Y.Text("affine:paragraph")),
  "a size that cannot be read as words": (doc) => void blocks(doc).get("note")!.set("prop:xywh", { toString: 1 }),
  "a size that is a map": (doc) => void blocks(doc).get("note")!.set("prop:xywh", new Y.Map()),
  "a group with a bad member": canvas("g", "group", "children", () => map({ [BAD]: true })),
  "a group whose members are a list": canvas("g", "group", "children", () => Y.Array.from([BAD])),
  "a mind map with a node under a bad one": canvas("m", "mindmap", "children", () => map({ a: { index: "a0", parent: BAD } })),
  "a connector from a bad id": canvas("c", "connector", "source", () => ({ id: BAD })),
  "a connector to a bad id, held in a shared map": canvas("c", "connector", "target", () => map({ id: BAD })),
  "a frame with a bad member": setting("affine:frame", "prop:childElementIds", () => map({ [BAD]: true })),
  "a frame with a bad member, as plain data": setting("affine:frame", "prop:childElementIds", () => ({ [BAD]: true })),
  "a framed view of a bad id": setting("affine:surface-ref", "prop:reference", () => BAD),
  "a database with a bad row": setting("affine:database", "prop:cells", () => map({ [BAD]: new Y.Map() })),
  "a card that points at a bad block": setting("affine:embed-linked-doc", "prop:params", () => map({ blockIds: Y.Array.from([BAD]) })),
  "a card that points at a bad element, as plain data": setting("affine:embed-linked-doc", "prop:params", () => ({ elementIds: [BAD] })),
  "a link that points at a bad block": link({ blockIds: [BAD] }),
  "a link that points at a bad row": link({ databaseRowId: BAD }),
  "a database whose view orders a bad card": setting("affine:database", "prop:views", () => Y.Array.from([
    map({ groupProperties: Y.Array.from([map({ key: "a", manuallyCardSort: Y.Array.from([BAD]) })]) })])),
  "a database view with a bad card, as plain data": setting("affine:database", "prop:views", () =>
    [{ groupProperties: [{ key: "a", manuallyCardSort: [BAD] }] }]),
  "an XML text as a setting": (doc) => void blocks(doc).get("first")!.set("prop:other", new Y.XmlText()),
  "an XML element inside a text": (doc) => textOf(doc, "first").insertEmbed(0, new Y.XmlElement("p")),
  "an XML fragment in a list": (doc) =>
    void blocks(doc).get("first")!.set("prop:other", Y.Array.from([new Y.XmlFragment()])),
  "an XML hook as a title": (doc) => void blocks(doc).get("note")!.set("prop:title", new Y.XmlHook("x")),
  "bytes as a setting": (doc) => void blocks(doc).get("first")!.set("prop:other", new Uint8Array([1, 2])),
  "bytes inside a setting": (doc) => void blocks(doc).get("first")!.set("prop:other", { a: [new Uint8Array([1])] }),
  "a big integer in a setting": (doc) => void blocks(doc).get("first")!.set("prop:other", { a: [1n] }),
  "a map inside a text": (doc) => textOf(doc, "first").insertEmbed(0, new Y.Map()),
  "an element under a bad id": (doc) => void elements(doc).set(BAD, element(BAD)),
  "an element that says another id": (doc) => void elements(doc).set("e1", element(BAD)),
  "an element that is plain data": (doc) => void elements(doc).set("e1", { id: BAD } as never),
  "elements that are plain data": (doc) =>
    void (blocks(doc).get("surface")!.get("prop:elements") as Y.Map<unknown>).set("value", { [BAD]: {} }),
  "a box of elements that is plain data": (doc) =>
    void blocks(doc).get("surface")!.set("prop:elements", { value: { [BAD]: {} } }),
  "elements on a block that is no surface": (doc) => void blocks(doc).get("first")!.set("prop:elements",
    new Y.Map<unknown>([["value", new Y.Map([[BAD, element(BAD)]])]])),
  "another root": (doc) => void doc.getMap("else").set("key", "value"),
  "a list entry on the root": (doc) => void doc.getArray("blocks-list").push([BAD]),
  "a document inside the note": (doc) => void blocks(doc).get("first")!.set("prop:doc", new Y.Doc()),
  "a sound change beside a bad one": (doc) => {
    addParagraph(doc, "good", "words")
    children(doc, "note").push([BAD])
  },
}

async function unchanged(edit: (doc: Y.Doc) => void): Promise<void> {
  const { id, note, page } = await fresh()
  const before = plain(await loaded(note))
  const vector = await stateVector(note)
  const told: unknown[] = []
  note.listen({ changed: (update) => told.push(update) })
  const answers = await page.send(note, (doc) => doc.transact(() => edit(doc)))
  expect(answers).toContainEqual({ refused: "id" })
  expect(plain(await loaded(note))).toEqual(before)
  expect(await stateVector(note)).toEqual(vector)
  expect(told).toEqual([])
  note.release()
  await live.close()
  expect(plain(onDisk(db, id))).toEqual(before)
}

describe("an update with an id that is not plain, or a shape a note may not have", () => {
  for (const [name, edit] of Object.entries(HOSTILE)) {
    it(`is refused: ${name}`, () => unchanged(edit))
  }

  it("is refused when the id is set after its block, or changed later", async () => {
    const { note, page } = await fresh()
    // A block with no id of its own, as one update, and its id in the next.
    expect((await page.send(note, (doc) => void blocks(doc).set("new", new Y.Map())))[0]).toHaveProperty("seq")
    for (const id of [BAD, "other"]) {
      expect((await page.send(note, (doc) => void blocks(doc).get("new")!.set("sys:id", id)))[0]).toEqual({ refused: "id" })
      await page.open(note)
    }
    expect((await page.send(note, (doc) => void blocks(doc).get("new")!.set("sys:id", "new")))[0]).toHaveProperty("seq")
    expect((await page.send(note, (doc) => void blocks(doc).get("new")!.set("sys:id", "other")))[0]).toEqual({ refused: "id" })
    expect(blocks(await loaded(note)).get("new")!.get("sys:id")).toBe("new")
    note.release()
  })

  it("takes references that name plain ids, and refuses a bad one added to them later", async () => {
    const { id, note, page } = await fresh()
    const good = [
      canvas("g", "group", "children", () => map({ first: true })),
      canvas("m", "mindmap", "children", () => map({ first: { index: "a0" }, g: { index: "a1", parent: "first" } })),
      canvas("c", "connector", "source", () => ({ position: [0, 0] })),
      canvas("d", "connector", "target", () => ({ id: "g" })),
      setting("affine:frame", "prop:childElementIds", () => map({ g: true })),
      (doc: Y.Doc) => void addBlock(doc, "view", "affine:surface-ref", "note", { "prop:reference": "" }),
      (doc: Y.Doc) => void addBlock(doc, "table", "affine:database", "note", { "prop:cells": map({ first: new Y.Map() }) }),
      link({ mode: "page", blockIds: ["first"], elementIds: ["g"] }),
      (doc: Y.Doc) => void addBlock(doc, "board", "affine:database", "note", { "prop:views": Y.Array.from([
        map({ groupProperties: Y.Array.from([map({ key: "a b", manuallyCardSort: Y.Array.from(["first"]) })]) })]) }),
    ]
    for (const edit of good) expect((await page.send(note, (doc) => doc.transact(() => edit(doc))))[0]).toHaveProperty("seq")
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    const holder = (doc: Y.Doc, key: string) => blocks(doc).get("holder")!.get(key) as Y.Map<unknown>
    const member = (doc: Y.Doc, key: string) => elements(doc).get(key)!.get("children") as Y.Map<unknown>
    const later: ((doc: Y.Doc) => unknown)[] = [
      (doc) => member(doc, "g").set(BAD, true),
      (doc) => member(doc, "m").set("first", { index: "a0", parent: BAD }),
      (doc) => holder(doc, "prop:childElementIds").set(BAD, true),
      (doc) => (blocks(doc).get("table")!.get("prop:cells") as Y.Map<unknown>).set(BAD, new Y.Map()),
      (doc) => blocks(doc).get("view")!.set("prop:reference", BAD),
    ]
    const before = plain(await loaded(again))
    for (const edit of later) expect((await (await Page.open(again)).send(again, edit))[0]).toEqual({ refused: "id" })
    expect(plain(await loaded(again))).toEqual(before)
    again.release()
  })

  it("takes what the editor writes that plain JSON would change, and keeps it as it was", async () => {
    const { id, note, page } = await fresh()
    const value = { none: undefined, not: Number.NaN, past: [Infinity, -Infinity], under: -0 }
    expect((await page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:numbers", value)))[0]).toHaveProperty("seq")
    note.release()
    await live.close()
    live = testNotes(db)
    const kept = blocks(await loaded(live.open(id))).get("first")!.get("prop:numbers")
    expect(kept).toStrictEqual(value)
  })

  it("is refused when code writes it", async () => {
    const { note } = await fresh()
    const before = plain(await loaded(note))
    for (const edit of Object.values(HOSTILE)) {
      const answer = await note.write(AGENT, writing((doc) => ({ result: doc.transact(() => edit(doc)) })), yes)
      expect(answer).toEqual({ refused: "id" })
    }
    expect(plain(await loaded(note))).toEqual(before)
    note.release()
  })

  it("is refused when it waited for what it needs first", async () => {
    const { note, page } = await fresh()
    const before = plain(await loaded(note))
    const [makes] = page.make((doc) => void addBlock(doc, "new", "affine:paragraph"))
    const [lists] = page.make((doc) => blocks(doc).get("new")!.set("prop:elements", { bad: BAD }))
    const results: unknown[] = []
    expect(await note.apply(lists, PERSON, { applied: (result) => results.push(result) })).toEqual({ waiting: true })
    expect(plain(await loaded(note))).toEqual(before)
    expect(await note.apply(makes, PERSON)).toHaveProperty("seq")
    expect(results).toEqual([{ refused: "id" }])
    expect(blocks(await loaded(note)).get("new")!.get("prop:elements")).toBeUndefined()
    note.release()
  })

  it("is refused when the stored note already has it", async () => {
    const { id, note } = await fresh()
    note.release()
    await live.close()
    const doc = onDisk(db, id)
    const vector = Y.encodeStateVector(doc)
    children(doc, "note").push([BAD])
    db.prepare("INSERT INTO human_note_updates (note_id, seq, data) VALUES (?, 1000, ?)")
      .run(id, Buffer.from(Y.encodeStateAsUpdate(doc, vector)))
    live = testNotes(db)
    const again = live.open(id)
    await expect(loaded(again)).rejects.toThrow("closed")
    await expect(again.write(AGENT, writing(() => ({ result: 1 })), yes)).resolves.toEqual({ refused: "closed" })
  })
})

/* ── Updates written by hand ─────────────────────────────────────────────── */

const varuint = (n: number): number[] => (n < 128 ? [n] : [128 | (n % 128), ...varuint(Math.floor(n / 128))])
const varstring = (s: string): number[] => [...varuint(Buffer.byteLength(s)), ...Buffer.from(s)]
const idBytes = ({ client, clock }: Y.ID): number[] => [...varuint(client), ...varuint(clock)]

/** A list entry holding one string, linked wherever it says, which no document writes. */
function forged(links: { origin?: Y.ID; rightOrigin?: Y.ID; parent?: Y.ID }, value: string, client = 7, clock = 0): Uint8Array {
  const info = 8 | (links.origin ? 0x80 : 0) | (links.rightOrigin ? 0x40 : 0)
  const parent = links.origin || links.rightOrigin ? [] : [0, ...idBytes(links.parent!)]
  return Uint8Array.from([
    1, 1, ...varuint(client), ...varuint(clock), info,
    ...(links.origin ? idBytes(links.origin) : []),
    ...(links.rightOrigin ? idBytes(links.rightOrigin) : []),
    ...parent,
    1, 119, ...varstring(value),
    0,
  ])
}

describe("an update that says one thing and would integrate as another", () => {
  const lastId = (type: Y.Text | Y.Array<string>): Y.ID => {
    let item = type._start!
    while (item.right) item = item.right
    return Y.createID(item.id.client, item.id.clock + item.length - 1)
  }

  it("cannot reach a list through a neighbour of another one", async () => {
    const { note, page } = await fresh()
    await page.send(note, (doc) => (blocks(doc).get("first")!.get("prop:text") as Y.Text).insert(0, "words"))
    const doc = await loaded(note)
    const list = children(doc, "note")
    const text = blocks(doc).get("first")!.get("prop:text") as Y.Text
    const entries = list.toArray()
    for (const update of [
      // After the list's last entry and before a character of the text, and the other way round.
      forged({ origin: lastId(list), rightOrigin: text._start!.id }, BAD),
      forged({ origin: lastId(text), rightOrigin: list._start!.id }, BAD, 8),
    ]) {
      // Yjs may take it for part of the text, where it is no id, or of the list, where it is refused.
      await note.apply(update, PERSON)
      expect(children(await loaded(note), "note").toArray()).toEqual(entries)
      expect(problems(await loaded(note))).toEqual([])
    }
    note.release()
  })

  it("is read as Yjs reads it when it names one writer twice", async () => {
    const { note } = await fresh()
    const list = children(await loaded(note), "note")
    const harmless = forged({ origin: lastId(list) }, "fine")
    const bad = forged({ origin: lastId(list) }, BAD)
    // Two blocks for the same writer, of which Yjs keeps the second.
    const both = Uint8Array.from([2, ...harmless.slice(1, -1), ...bad.slice(1, -1), 0])
    await note.apply(both, PERSON)
    expect(children(await loaded(note), "note").toArray()).not.toContain(BAD)
    note.release()
  })

  it("is refused when it is not an update at all", async () => {
    const { note } = await fresh()
    expect(await note.apply(Uint8Array.from([255, 255, 255, 3]), PERSON)).toEqual({ refused: "unreadable" })
    note.release()
  })
})

/* ── Random rounds ───────────────────────────────────────────────────────── */

const PLAIN = /^[A-Za-z0-9_-]+$/

/** What a note may be, asked of the document itself and sharing nothing with the check. */
function problems(doc: Y.Doc): string[] {
  const found: string[] = []
  if ([...doc.share.keys()].some((name) => name !== "blocks")) found.push("root")
  for (const [id, block] of blocks(doc)) {
    if (!PLAIN.test(id) || !(block instanceof Y.Map)) found.push(`block ${id}`)
    if (!(block instanceof Y.Map)) continue
    if (block.has("sys:id") && block.get("sys:id") !== id) found.push(`sys:id of ${id}`)
    const list = block.get("sys:children")
    if (block.has("sys:children") && !(list instanceof Y.Array)) found.push(`list of ${id}`)
    if (list instanceof Y.Array && !list.toArray().every((child) => typeof child === "string" && PLAIN.test(child))) {
      found.push(`entry of ${id}`)
    }
    const box = block.get("prop:elements")
    if (box === undefined) continue
    const value = box instanceof Y.Map ? box.get("value") : "none"
    if (!(box instanceof Y.Map) || (value !== undefined && !(value instanceof Y.Map))) found.push(`box of ${id}`)
    if (!(value instanceof Y.Map)) continue
    for (const [name, one] of value) {
      if (!PLAIN.test(name) || !(one instanceof Y.Map) || (one.has("id") && one.get("id") !== name)) found.push(`element ${name}`)
    }
  }
  return found
}

describe("random updates, sound and not, in and out of order", () => {
  it("never leave a note with anything it may not have", async () => {
    const seed = Number(process.env.NOTES_SEED ?? Date.now() % 1e9)
    const rng = random(seed)
    const pick = <T>(list: readonly T[]): T => list[rng.below(list.length)]
    for (let round = 0; round < 40; round++) {
      const { id, note, page } = await fresh()
      let queue: Uint8Array[] = []
      for (let step = 0; step < 40; step++) {
        const word = `w${round}x${step}`
        const sound: ((doc: Y.Doc) => void)[] = [
          (doc) => addParagraph(doc, word, "words"),
          (doc) => children(doc, "note").length && children(doc, "note").delete(0, 1),
          (doc) => void elements(doc).set(word, element(word)),
          (doc) => (blocks(doc).get("page")!.get("prop:title") as Y.Text).insert(0, "x"),
          (doc) => void blocks(doc).delete(pick([...blocks(doc).keys()].filter((key) => !["page", "note", "surface"].includes(key)).concat("none"))),
        ]
        const edit = rng.chance(0.6) ? pick(sound) : pick(Object.values(HOSTILE))
        try {
          queue.push(...page.make((doc) => doc.transact(() => edit(doc))))
        } catch {
          // The page's own copy has drifted too far for this edit.
        }
        if (rng.chance(0.4)) continue
        if (queue.length > 1 && rng.chance(0.3)) queue.reverse()
        if (queue.length > 1 && rng.chance(0.3)) queue = [Y.mergeUpdates(queue)]
        const answers = queue.splice(0).map(async (update) => await note.apply(update, PERSON))
        expect(problems(await loaded(note)), `seed ${seed}, round ${round}, step ${step}`).toEqual([])
        if (answers.some((answer) => "refused" in answer)) await page.open(note)
      }
      note.release()
      await live.close()
      expect(problems(onDisk(db, id)), `seed ${seed}, round ${round}, on disk`).toEqual([])
    }
  }, 60_000)
})
