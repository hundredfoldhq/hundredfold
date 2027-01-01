/** Words that arrive late, through the live document: T026's cases, and what arrives for a row or shape that is gone. */
import * as Y from "yjs"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { ChangeRecorder, type Stated } from "../change-record.js"
import { undoChange } from "../changes.js"
import { forwardLate } from "../forward.js"
import { type Author, type LiveNote, type LiveNotes } from "../live.js"
import { storedParts } from "../live-store.js"
import type { Recorded, Unplaced } from "../live-types.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, AGENT, blocks, children, elements, loaded, marksIn, Page, PERSON, textOf, writeStart, yes, stateVector,
} from "./live-world.js"

const ANN: Author = PERSON
const BEN: Author = { person: "user:2" }

let db: ReturnType<typeof initDb>
let live: LiveNotes
let history: Recorded[]
let unplaced: Unplaced[]
/** Set by a test: the records of a change cannot be read, and this counts the tries. */
let unreadable: { reads: number } | undefined

/** What `work` writes to `copy`, kept as the history keeps it. */
function recorded(by: Author, copy: Y.Doc, work: (doc: Y.Doc) => Stated, replaced: Stated["replaced"] = []): Stated {
  // Which block took whose place is read as each transaction ends, so it is said beforehand.
  const stated: Stated = { copies: [], replaced }
  const recorder = new ChangeRecorder(stated)
  // The live document runs the whole of a write as one transaction, which ends after this returns.
  copy.once("afterTransaction", (tr: Y.Transaction) => recorder.add(tr))
  const result = work(copy)
  Object.assign(stated, result)
  let closed: Recorded["record"] | undefined
  history.push({ by, get record() { return (closed ??= recorder.close()) } })
  return result
}

beforeAll(() => {
  db = initDb()
})
/** The live document as the gateway makes it, with a history that keeps every change and hidden write. */
const opened = (): LiveNotes =>
  testNotes(db, {
    afterUpdate: (arrived) => {
      // The last of what the live document keeps is the change at hand. The test keeps the rest itself.
      const current = (): Recorded => arrived.records().at(-1)!
      const done = forwardLate({
        ...arrived,
        records: () => {
          if (!unreadable) return [...history, current()]
          unreadable.reads++
          throw new Error("These records cannot be read")
        },
      })
      // Read when it is asked for, as it stands then: the live document adds to it once the writes are in.
      history.push({ by: arrived.by, get record() { return current().record } })
      unplaced.push(...(done?.unplaced ?? []))
      // What is part of the update's change is in its record, and has none of its own.
      return done && {
        ...done,
        writes: done.writes.map((one) =>
          one.own ? one : { ...one, write: (copy: Y.Doc) => recorded(one.by, copy, one.write) }),
      }
    },
  })

beforeEach(() => {
  vi.useFakeTimers()
  history = []
  unplaced = []
  unreadable = undefined
  live = opened()
})
afterEach(async () => {
  await live.close()
  vi.useRealTimers()
})
afterAll(() => {
  __closeDbForTest()
})

/** A note whose first paragraph says `milk`. */
async function fresh(build: (doc: Y.Doc) => void = () => {}): Promise<LiveNote> {
  const note = live.open(addNoteRow(db))
  const page = await Page.open(note)
  await page.send(note, (doc) => {
    writeStart(doc)
    textOf(doc, "first").insert(0, "milk")
    build(doc)
  })
  // What was typed to set the note up is a change that is over.
  note.listen({}, page.by)()
  history = []
  return note
}

/** The paragraph `id` as a task `to`, the way a change of kind is made: a new block in the old one's place. */
function intoTask(id: string, to: string, flavour = "affine:list") {
  const edit = (doc: Y.Doc): Stated => {
    doc.transact(() => {
      const list = children(doc, "note")
      const at = list.toArray().indexOf(id)
      const words = new Y.Text(textOf(doc, id).toString())
      addBlock(doc, to, flavour, undefined, { ...(flavour === "affine:list" ? { "prop:type": "todo" } : {}), "prop:text": words })
      list.insert(at, [to])
      list.delete(at + 1, 1)
      blocks(doc).delete(id)
    })
    return { copies: [], replaced: [[id, to]] }
  }
  return Object.assign(edit, { replaced: [[id, to]] as Stated["replaced"] })
}

/** The text of block `id` joined to the one before it. */
const join = (into: string, id: string) => (doc: Y.Doc): void => {
  doc.transact(() => {
    textOf(doc, into).insert(textOf(doc, into).length, textOf(doc, id).toString())
    const list = children(doc, "note")
    list.delete(list.toArray().indexOf(id), 1)
    blocks(doc).delete(id)
  })
}

const remove = (id: string) => (doc: Y.Doc): Stated => {
  doc.transact(() => {
    const list = children(doc, "note")
    list.delete(list.toArray().indexOf(id), 1)
    blocks(doc).delete(id)
  })
  return { copies: [], replaced: [] }
}

const agentDoes = (note: LiveNote, work: ReturnType<typeof intoTask>): Promise<unknown> =>
  note.write(AGENT, writing((copy) => ({ result: null, stated: recorded(AGENT, copy, work, work.replaced) })), yes)

const typing = (words: string, id = "first") => (doc: Y.Doc): void => textOf(doc, id).insert(textOf(doc, id).length, words)

/** Applies each update as a change of its own: its writer leaves after it, which ends what they were typing. */
const apply = async (note: LiveNote, updates: Uint8Array[], by: Author = ANN) => {
  const answers = []
  for (const update of updates) {
    const off = note.listen({}, by)
    answers.push(await note.apply(update, by, { oneAction: true }))
    off()
    // Asked in the note's turn after it, so that the change is over once this is answered.
    await note.stateVector(by)
  }
  return answers
}

/** The words of every block that is in the note. */
const words = async (note: LiveNote): Promise<Record<string, string>> =>
  Object.fromEntries(
    [...blocks(await loaded(note))].flatMap(([id, block]) => {
      const text = block.get("prop:text")
      return text instanceof Y.Text && text.length ? [[id, text.toString()]] : []
    }),
  )

describe("words that arrive for a block that was replaced meanwhile", () => {
  it("land in the task an agent made of the paragraph while a person typed in it", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    const held = ann.make(typing(" and eggs"))
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
    expect(unplaced).toEqual([])
  })

  it("land there after ten minutes offline, key by key", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    const held = [..." and eggs"].flatMap((char) => ann.make(typing(char)))
    await agentDoes(note, intoTask("first", "task"))
    vi.advanceTimersByTime(10 * 60_000)
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
    expect(unplaced).toEqual([])
  })

  it("lose what was erased while typing them offline", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    const held = ann.make(typing(" and egs"))
    held.push(...ann.make((doc) => textOf(doc, "first").delete(textOf(doc, "first").length - 1, 1)))
    held.push(...ann.make(typing("gs")))
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
  })

  it("all land there, however many separate stretches they arrive in", { timeout: 60_000 }, async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    // Each key is put in front of the one before, so none of them goes on from another.
    ann.make((doc) => doc.transact(() => {
      for (let key = 0; key < 6_000; key++) textOf(doc, "first").insert(4, String(key % 10))
    }))
    const typed = textOf(ann.doc, "first").toString()
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, [await answer(note, ann)])
    expect(await words(note)).toEqual({ task: typed })
    expect(unplaced).toEqual([])
  })

  it("leave the note as it was with late erasing and typing undone, where the erased block is gone since", async () => {
    const note = await fresh((doc) => addBlock(doc, "second", "affine:paragraph", "note", { "prop:text": new Y.Text("bread") }))
    const ann = await Page.open(note)
    ann.make((doc) => doc.transact(() => {
      textOf(doc, "first").delete(0, 2)
      // Shares a letter with what is erased, and is typed where nothing has to carry it.
      textOf(doc, "second").insert(5, " me")
    }))
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, [await answer(note, ann)])
    expect(await words(note)).toEqual({ task: "lk", second: "bread me" })
    const typed = history.length - 1
    // With the task gone, the undo has nowhere to put the erased letters back.
    await note.write(AGENT, writing((copy) => ({ result: null, stated: recorded(AGENT, copy, remove("task")) })), yes)
    await undone(note, typed)
    expect(await words(note)).toEqual({ second: "bread" })
  })

  it("follow two replacements in a row", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    const held = ann.make(typing(" and eggs"))
    await agentDoes(note, intoTask("first", "task"))
    await agentDoes(note, intoTask("task", "again", "affine:paragraph"))
    await apply(note, held)
    expect(await words(note)).toEqual({ again: "milk and eggs" })
    expect(unplaced).toEqual([])
  })

  it("are put in once when an update is sent twice", async () => {
    const note = await fresh()
    const held = (await Page.open(note)).make(typing(" and eggs"))
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, [...held, ...held])
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
  })

  it.each([
    ["one way round", 0, 1],
    ["the other", 1, 0],
  ])("are each put in once when two people's arrive %s", async (_name, first, second) => {
    const note = await fresh()
    const late = [(await Page.open(note)).make(typing(" eggs")), (await Page.open(note, BEN)).make(typing(" jam"))]
    const by = [ANN, BEN]
    await agentDoes(note, intoTask("first", "task"))
    await apply(note, late[first], by[first])
    await apply(note, late[second], by[second])
    expect([...(await words(note)).task].sort().join("")).toBe([..."milk eggs jam"].sort().join(""))
    expect((await words(note)).task).toContain(" eggs")
    expect((await words(note)).task).toContain(" jam")
    expect(unplaced).toEqual([])
  })

  it("follow a join", async () => {
    const note = await fresh((doc) => addParagraph(doc, "second", "bread"))
    const ann = await Page.open(note)
    const held = ann.make(typing(" rolls", "second"))
    await apply(note, (await Page.open(note, BEN)).make(join("first", "second")), BEN)
    await apply(note, held)
    expect(await words(note)).toEqual({ first: "milkbread rolls" })
    expect(unplaced).toEqual([])
  })

  it("are carried on when it is the change of kind that arrives late", async () => {
    const note = await fresh()
    const ben = await Page.open(note, BEN)
    const held = ben.make(intoTask("first", "task"))
    await apply(note, (await Page.open(note)).make(typing(" and eggs")))
    await apply(note, held, BEN)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
    expect(unplaced).toEqual([])
  })

  it("are offered to their typist alone where the block was simply removed", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    const held = ann.make(typing(" and eggs"))
    await apply(
      note,
      (await Page.open(note, BEN)).make((doc) =>
        doc.transact(() => {
          children(doc, "note").delete(0, 1)
          blocks(doc).delete("first")
        }),
      ),
      BEN,
    )
    await apply(note, held)
    expect(await words(note)).toEqual({})
    expect(unplaced).toEqual([{ by: ANN, block: "first", text: " and eggs", units: expect.any(Array) }])
  })

  it("never name a block by an id that is not plain, whatever a stored record says", async () => {
    const note = await fresh()
    const held = (await Page.open(note)).make(typing(" and eggs"))
    await apply(
      note,
      (await Page.open(note, BEN)).make((doc) =>
        doc.transact(() => {
          children(doc, "note").delete(0, 1)
          blocks(doc).delete("first")
        }),
      ),
      BEN,
    )
    // The records as they stand now, to be altered.
    history = history.map(({ by, record }) => ({ by, record }))
    for (const gone of history.flatMap(({ record }) => record.gone ?? [])) gone.block = "not plain"
    await apply(note, held)
    expect(unplaced).toEqual([{ by: ANN, block: null, text: " and eggs", units: expect.any(Array) }])
  })
})

const table = (doc: Y.Doc): Y.Map<unknown> => blocks(doc).get("table")!

function line(doc: Y.Doc, axis: "rows" | "columns", id: string): void {
  table(doc).set(`prop:${axis}.${id}.${axis === "rows" ? "rowId" : "columnId"}`, id)
  table(doc).set(`prop:${axis}.${id}.order`, id)
}

/** As the editor takes a row or a column out: with the cells it can see. */
const removeLine = (axis: "rows" | "columns", id: string) => (doc: Y.Doc): void => {
  doc.transact(() => {
    for (const key of [...table(doc).keys()]) {
      const cell = axis === "rows" ? key.startsWith(`prop:cells.${id}:`) : key.endsWith(`:${id}.text`)
      if (key.startsWith(`prop:${axis}.${id}.`) || cell) table(doc).delete(key)
    }
  })
}

/** A table of two rows and two columns, with one cell started. */
function withTable(doc: Y.Doc): void {
  addBlock(doc, "table", "affine:table", "note")
  for (const id of ["r1", "r2"]) line(doc, "rows", id)
  for (const id of ["c1", "c2"]) line(doc, "columns", id)
  table(doc).set("prop:cells.r1:c1.text", new Y.Text("one"))
}

const startCell = (cell: string, text: string) => (doc: Y.Doc): void =>
  void table(doc).set(`prop:cells.${cell}.text`, new Y.Text(text))

const lost = (by: Author, block: string, text: string): Unplaced => ({ by, block, text })

/** What the database holds of each report of this note's: whether the records said who typed it. */
const knownTypist = (note: LiveNote): unknown[] =>
  db.prepare("SELECT typist_known FROM human_note_unplaced WHERE note_id = ?").pluck().all(note.id)

describe.each([
  ["row", "rows", "r1"],
  ["column", "columns", "c1"],
] as const)("words in a cell of a %s that is gone", (_name, axis, id) => {
  const other = axis === "rows" ? "r1:c2" : "r2:c1"

  it("are reported when typed in a cell that had words", async () => {
    const note = await fresh(withTable)
    const held = (await Page.open(note)).make((doc) => (table(doc).get("prop:cells.r1:c1.text") as Y.Text).insert(3, " two"))
    await apply(note, (await Page.open(note, BEN)).make(removeLine(axis, id)), BEN)
    await apply(note, held)
    expect(unplaced).toEqual([{ ...lost(ANN, "table", " two"), units: expect.any(Array) }])
  })

  it("are reported when they start a cell, and arrive after", async () => {
    const note = await fresh(withTable)
    const held = (await Page.open(note)).make(startCell(other, "late"))
    await apply(note, (await Page.open(note, BEN)).make(removeLine(axis, id)), BEN)
    await apply(note, held)
    expect(unplaced).toEqual([lost(ANN, "table", "late")])
    expect(String(table(await loaded(note)).get(`prop:cells.${other}.text`))).toBe("late")
  })

  it("are reported to their typist when the removal is what arrives late", async () => {
    const note = await fresh(withTable)
    const held = (await Page.open(note, BEN)).make(removeLine(axis, id))
    await apply(note, (await Page.open(note)).make(startCell(other, "late")))
    await apply(note, held, BEN)
    expect(unplaced).toEqual([lost(ANN, "table", "late")])
    expect(knownTypist(note)).toEqual([1])
  })

  it("are put down to whoever removed them, as of no known typist, where nothing records them", async () => {
    const note = await fresh(withTable)
    const held = (await Page.open(note, BEN)).make(removeLine(axis, id))
    await apply(note, (await Page.open(note)).make(startCell(other, "late")))
    history = []
    await apply(note, held, BEN)
    expect(unplaced).toEqual([{ ...lost(BEN, "table", "late"), unknownTypist: true }])
    expect(knownTypist(note)).toEqual([0])
  })
})

const OTHER: Author = { person: "user:3" }
const MOVER: Author = { person: "user:4" }

/** A split of `id` at its start: all it says goes to a new paragraph. */
const splitOff = (id: string) => (doc: Y.Doc): void => {
  doc.transact(() => {
    addParagraph(doc, "split", textOf(doc, id).toString())
    textOf(doc, id).delete(0, textOf(doc, id).length)
  })
}

describe("words removed late that somebody else has moved since", () => {
  it.each<[string, Array<(doc: Y.Doc) => void>]>([
    ["joined to the paragraph before", [join("first", "second")]],
    ["split off, joined back and joined on", [splitOff("second"), join("second", "split"), join("first", "second")]],
    ["made another kind and joined on", [(doc) => void intoTask("second", "task")(doc), join("first", "task")]],
  ])("are each told to whoever typed them, once they have been %s", async (_name, moves) => {
    const note = await fresh((doc) => addParagraph(doc, "second", ""))
    const removal = (await Page.open(note, BEN)).make((doc) => void remove("first")(doc))
    await apply(note, (await Page.open(note)).make(typing("ANNS", "second")))
    await apply(note, (await Page.open(note, OTHER)).make(typing(" CAROLS", "second")), OTHER)
    for (const move of moves) await apply(note, (await Page.open(note, MOVER)).make(move), MOVER)
    await apply(note, removal, BEN)
    expect(unplaced.map(({ by, text }) => [by, text])).toEqual([[ANN, "ANNS"], [OTHER, " CAROLS"]])
  })

  it("are told to whoever typed them where the gateway carried them over a join that had not seen them", async () => {
    const note = await fresh((doc) => addParagraph(doc, "second", ""))
    const removal = (await Page.open(note, BEN)).make((doc) => void remove("first")(doc))
    const joined = (await Page.open(note, MOVER)).make(join("first", "second"))
    await apply(note, (await Page.open(note)).make(typing("ANNS", "second")))
    await apply(note, joined, MOVER)
    await apply(note, removal, BEN)
    expect(unplaced.map(({ by, text }) => [by, text])).toEqual([[ANN, "ANNS"]])
  })

  describe("taken elsewhere, where a record is wrong about their copies", () => {
    /** The end of `first` in a block of its own, which the page lists or not. */
    const movesEnd = (listed: boolean) => (doc: Y.Doc): void => doc.transact(() => {
      const text = textOf(doc, "first")
      addBlock(doc, "end", "affine:paragraph", undefined, { "prop:text": new Y.Text(text.toString().slice(2)) })
      if (listed) children(doc, "note").push(["end"])
      text.delete(2, text.length - 2)
    })
    const idOf = (doc: Y.Doc, id: string): [number, number] => {
      const { client, clock } = textOf(doc, id)._start!.id
      return [client, clock]
    }

    const beside = (id: string, words: string) => (doc: Y.Doc): void => doc.transact(() => {
      addBlock(doc, id, "affine:paragraph", undefined, { "prop:text": new Y.Text(words) })
      children(doc, "note").push([id])
    })

    it("stay where the copy is another letter", async () => {
      const note = await fresh()
      const late = await Page.open(note)
      await agentDoes(note, intoTask("first", "task"))
      await apply(note, (await Page.open(note)).make(beside("other", "abcd")))
      const now = await loaded(note)
      const from = idOf(late.doc, "first")
      const copies = ["other", "task"].map((id) => [...from, ...idOf(now, id), 4]) as Recorded["record"]["copies"]
      history = [{ by: AGENT, record: { ...history[0].record, copies } }]
      await apply(note, late.make(movesEnd(true)))
      expect(await words(note)).toEqual({ task: "mi", other: "abcd", end: "lk" })
      note.release()
    })

    it("stay where there are two copies, and nothing else of them can be seen", async () => {
      const note = await fresh()
      const late = await Page.open(note)
      await agentDoes(note, intoTask("first", "task"))
      await apply(note, (await Page.open(note)).make(beside("again", "milk")))
      const [client, clock] = idOf(late.doc, "first")
      const now = await loaded(note)
      const copies = ["task", "again"].map((id) => [client, clock, ...idOf(now, id), 4]) as Recorded["record"]["copies"]
      history = [{ by: AGENT, record: { ...history[0].record, copies } }]
      await apply(note, late.make(movesEnd(false)))
      const all = await words(note)
      expect([all.task, all.again]).toEqual(["milk", "milk"])
      note.release()
    })
  })

  it("are reported, whatever a record says of them, where the note does not have them", async () => {
    const note = await fresh()
    const late = await Page.open(note)
    await agentDoes(note, intoTask("first", "task"))
    const clock = Y.getState(late.doc.store, late.doc.clientID)
    const typed = late.make(typing(" and eggs"))
    // The copy it names has never been.
    const copies = [[late.doc.clientID, clock, 1, 1000, 9]] as Recorded["record"]["copies"]
    history.push({ by: BEN, record: { ...history[0].record, steps: [], copies, gone: [] } })
    await apply(note, typed)
    expect(await words(note)).toEqual({ task: "milk" })
    expect(unplaced.map(({ by, text }) => ({ by, text }))).toEqual([{ by: ANN, text: " and eggs" }])
    note.release()
  })

  it("are reported with the records read once where they cannot be read, and in one piece", async () => {
    const note = await fresh(withTable)
    const removal = (await Page.open(note, BEN)).make(removeLine("columns", "c1"))
    const cell = (doc: Y.Doc) => table(doc).get("prop:cells.r2:c1.text") as Y.Text
    await apply(note, (await Page.open(note)).make(startCell("r2:c1", "a".repeat(300))))
    // Three stretches, each of which the records would be asked about.
    await apply(note, (await Page.open(note, OTHER)).make(appendTo(cell, "b")), OTHER)
    await apply(note, (await Page.open(note)).make(appendTo(cell, "c")))
    unreadable = { reads: 0 }
    await apply(note, removal, BEN)
    expect(unplaced).toEqual([{ ...lost(BEN, "table", `${"a".repeat(300)}bc`), unknownTypist: true }])
    // Once to name typists, and once to look for where late words go.
    expect(unreadable.reads).toBeLessThanOrEqual(2)
  })
})

const appendTo = (text: (doc: Y.Doc) => Y.Text, words: string) => (doc: Y.Doc): void => {
  const found = text(doc)
  found.insert(found.length, words)
}

describe("words two people typed where nobody sees them any more", () => {
  it("are each told to whoever typed them, and to nobody else", async () => {
    const note = await fresh(withTable)
    const removal = (await Page.open(note, BEN)).make(removeLine("columns", "c1"))
    const cell = (doc: Y.Doc) => table(doc).get("prop:cells.r2:c1.text") as Y.Text
    await apply(note, (await Page.open(note)).make(startCell("r2:c1", "ANNS")))
    await apply(note, (await Page.open(note, OTHER)).make(appendTo(cell, " CAROLS")), OTHER)
    await apply(note, removal, BEN)
    expect(unplaced).toEqual([lost(ANN, "table", "ANNS"), lost(OTHER, "table", " CAROLS")])
  })

  it("are so told for a shape's label, whoever drew the shape being told of it", async () => {
    const note = await fresh(twoShapes)
    const removal = (await Page.open(note, BEN)).make(removeShape("b"))
    const label = (doc: Y.Doc) => elements(doc).get("link")!.get("text") as Y.Text
    await apply(note, (await Page.open(note)).make(connector("a", "b")))
    await apply(note, (await Page.open(note, OTHER)).make(appendTo(label, " CAROLS")), OTHER)
    await apply(note, removal, BEN)
    expect(unplaced).toEqual([lost(ANN, "surface", "then"), lost(OTHER, "surface", " CAROLS")])
  })
})

const shape = (id: string) => (doc: Y.Doc): void => void elements(doc).set(id, new Y.Map<unknown>([["type", "shape"]]))

const connector = (from: string, to: string) => (doc: Y.Doc): void =>
  void elements(doc).set(
    "link",
    new Y.Map<unknown>([["type", "connector"], ["source", { id: from }], ["target", { id: to }], ["text", new Y.Text("then")]]),
  )

const group = (ids: string[]) => (doc: Y.Doc): void =>
  void elements(doc).set(
    "both",
    new Y.Map<unknown>([["type", "group"], ["children", new Y.Map(ids.map((id) => [id, true]))]]),
  )

const removeShape = (id: string) => (doc: Y.Doc): void => void elements(doc).delete(id)

const twoShapes = (doc: Y.Doc): void => {
  shape("a")(doc)
  shape("b")(doc)
}

describe.each([
  ["a connector ending on", connector("a", "b"), "then"],
  ["a group listing", group(["a", "b"]), ""],
])("%s a shape that is gone", (_name, draw, text) => {
  it("is reported to whoever drew it when it arrives after", async () => {
    const note = await fresh(twoShapes)
    const held = (await Page.open(note)).make(draw)
    await apply(note, (await Page.open(note, BEN)).make(removeShape("b")), BEN)
    await apply(note, held)
    expect(unplaced).toEqual([lost(ANN, "surface", text)])
  })

  it("is reported to whoever drew it when the removal is what arrives late", async () => {
    const note = await fresh(twoShapes)
    const held = (await Page.open(note, BEN)).make(removeShape("b"))
    await apply(note, (await Page.open(note)).make(draw))
    await apply(note, held, BEN)
    expect(unplaced).toEqual([lost(ANN, "surface", text)])
  })
})

describe("a connector that already ends on nothing", () => {
  it("is not reported again when it is moved, only the words typed on it after", async () => {
    const note = await fresh(twoShapes)
    const page = await Page.open(note)
    const held = page.make(connector("a", "b"))
    await apply(note, (await Page.open(note, BEN)).make(removeShape("b")), BEN)
    await apply(note, held)
    const link = (doc: Y.Doc): Y.Map<unknown> => elements(doc).get("link")!
    await apply(note, page.make((doc) => void link(doc).set("xywh", "[1,1,1,1]")))
    for (const c of "ab") await apply(note, page.make((doc) => (link(doc).get("text") as Y.Text).insert(0, c)))
    expect(unplaced).toEqual([lost(ANN, "surface", "then"), lost(ANN, "surface", "a"), lost(ANN, "surface", "b")])
  })
})

describe("what the editor itself takes out", () => {
  it("is not reported: a row with its cells, a shape with what was on it", async () => {
    const note = await fresh((doc) => {
      withTable(doc)
      twoShapes(doc)
      connector("a", "b")(doc)
    })
    const page = await Page.open(note)
    await apply(note, page.make(removeLine("rows", "r1")))
    await apply(note, page.make((doc) => doc.transact(() => [removeShape("link")(doc), removeShape("b")(doc)])))
    await apply(note, page.make(typing(" and eggs")))
    expect(unplaced).toEqual([])
  })
})

/** The history's undo of one change or hidden write, which it says the record of is. */
async function undone(note: LiveNote, index: number): Promise<void> {
  await note.write(ANN, writing((copy) => {
    const later = history.slice(index + 1).map((one) => one.record)
    // Not on the copy itself, which is in a transaction: an undo is not made inside one.
    const beside = new Y.Doc()
    Y.applyUpdate(beside, Y.encodeStateAsUpdate(copy))
    beside.getMap("blocks")
    history.push({ by: ANN, record: undoChange(beside, history[index].record, later, {}).record, restores: true })
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(beside, Y.encodeStateVector(copy)))
    return { result: null }
  }), yes)
}

/** What a page sends on connecting again: what the note lacks, and everything the page knows to be deleted. */
const answer = async (note: LiveNote, page: Page): Promise<Uint8Array> => Y.encodeStateAsUpdate(page.doc, await stateVector(note))

const erasesLast = (doc: Y.Doc): void => textOf(doc, "first").delete(textOf(doc, "first").length - 1, 1)

/** Ann types and erases a letter offline, in a paragraph an agent makes a task of meanwhile. */
async function erasedOffline() {
  const note = await fresh()
  const [ann, ben] = [await Page.open(note), await Page.open(note, BEN)]
  const held = ann.make(typing(" and eggs"))
  const erasure = ann.make(erasesLast)
  // Ben's page has what Ann did, and has not seen what the agent does next.
  for (const update of [...held, ...erasure]) ben.receive(update)
  await agentDoes(note, intoTask("first", "task"))
  await apply(note, held)
  return { note, ann, ben, erasure }
}

describe("an erasure, carried once", () => {
  async function carried() {
    const made = await erasedOffline()
    await apply(made.note, made.erasure)
    expect(await words(made.note)).toEqual({ task: "milk and egg" })
    return made
  }
  type Carried = Awaited<ReturnType<typeof carried>>

  /** Every way the old name of the letter can come again. */
  async function namedAgain({ note, ann, ben, erasure }: Carried): Promise<void> {
    const fromAnn = await answer(note, ann)
    const fromBen = await answer(note, ben)
    for (const update of [...erasure, fromAnn, fromBen]) {
      await apply(note, [update])
      expect(await words(note)).toEqual({ task: "milk and eggs" })
    }
  }

  it("leaves the letter alone once it has been brought back by undoing", async () => {
    const made = await carried()
    await undone(made.note, history.length - 1)
    expect(await words(made.note)).toEqual({ task: "milk and eggs" })
    await namedAgain(made)
    expect(unplaced).toEqual([])
  })

  it("leaves it alone too where the history does not say that a change brought it back", async () => {
    const made = await carried()
    await undone(made.note, history.length - 1)
    delete history.at(-1)!.restores
    await namedAgain(made)
  })

  /** A version from before the erasure put back: the letter is a new one, said to be a copy of the erased one. */
  async function restored({ note }: Carried): Promise<void> {
    const task = async () => textOf(await loaded(note), "task")
    const erased = history.at(-1)!.record.steps.flatMap((step) => step.cuts)[0].runs[0]
    await note.write(ANN, writing((copy) => {
      const stated = recorded(ANN, copy, (doc) => {
        const text = textOf(doc, "task")
        text.insert(text.length, "s")
        let item = text._start!
        while (item.right) item = item.right
        return { copies: [[erased[0], erased[1], item.id.client, item.id.clock + item.length - 1, 1]], replaced: [] }
      })
      return { result: null, stated }
    }), yes)
    history.at(-1)!.restores = true
    expect((await task()).toString()).toBe("milk and eggs")
  }

  it("leaves the letter alone once a version that has it is restored", async () => {
    const made = await carried()
    await restored(made)
    await namedAgain(made)
  })

  it.each([["undone", async (made: Carried) => await undone(made.note, history.length - 1)], ["restored", restored]] as const)(
    "leaves the letter alone after the note was let go and loaded again, once it was %s",
    async (_name, bring) => {
      const made = await carried()
      await bring(made)
      const { id } = made.note
      await live.close()
      live = opened()
      await namedAgain({ ...made, note: live.open(id) })
    },
  )

  it("leaves alone what an undo brought back before the erasure was ever named", async () => {
    const { note, erasure } = await erasedOffline()
    const turn = history.findIndex(({ record }) => record.replaced.length)
    await undone(note, turn)
    expect(await words(note)).toEqual({ first: "milk and eggs" })
    await apply(note, erasure)
    expect(await words(note)).toEqual({ first: "milk and eggs" })
  })
})

describe("what the live document does with what the step says", () => {
  it("records what is carried over for the sender as part of their change, so that undoing it takes it out", async () => {
    const note = await fresh()
    const held = (await Page.open(note)).make(typing(" and eggs"))
    await agentDoes(note, intoTask("first", "task"))
    const made = history.length
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
    // One record for the one update, and none beside it.
    expect(history).toHaveLength(made + 1)
    await undone(note, made)
    expect(await words(note)).toEqual({ task: "milk" })
    await undone(note, history.length - 1)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
  })

  it.each([
    ["a change of kind", (note: LiveNote) => agentDoes(note, intoTask("first", "task")), "task"],
    ["a join", async (note: LiveNote) => await apply(note, (await Page.open(note, BEN)).make(join("note-top", "first")), BEN), "note-top"],
  ] as const)(
    "undoes, after %s, what they typed late with what they typed around it, the replacement undone in between",
    async (_name, replaces, into) => {
      const note = await fresh((doc) => {
        children(doc, "note").delete(0, 1)
        addParagraph(doc, "note-top", "top ")
        children(doc, "note").push(["first"])
        addParagraph(doc, "second", "bread")
      })
      const ann = await Page.open(note)
      const held = [typing(" rye", "second"), typing(" and eggs"), typing(" rolls", "second")].flatMap((edit) => ann.make(edit))
      await replaces(note)
      const before = await words(note)
      const replacement = history.length - 1
      // Where the words are after an undo of the replacement is that undo's affair; here, how often.
      const typedLate = async (): Promise<number> => Object.values(await words(note)).join("|").split(" and eggs").length - 1
      await apply(note, [Y.mergeUpdates(held)])
      const own = history.length - 1
      expect(own).toBe(replacement + 1)
      const after = await words(note)
      expect(after[into]).toContain("milk and eggs")
      expect(after.second).toBe("bread rye rolls")

      await undone(note, own)
      expect(await words(note)).toEqual(before)
      await undone(note, history.length - 1)
      expect(await words(note)).toEqual(after)

      await undone(note, replacement)
      expect(await typedLate()).toBe(1)
      await undone(note, own)
      expect(await typedLate()).toBe(0)
      expect((await words(note)).second).toBe("bread")
      await undone(note, history.length - 1)
      expect(await typedLate()).toBe(1)
      expect((await words(note)).second).toBe("bread rye rolls")
    },
  )

  it("leaves a record that does no harm where the database will not take the sender's own write", async () => {
    const note = await fresh()
    const heard: Unplaced[] = []
    note.listen({ unplaced: (items) => void heard.push(...items) }, ANN)
    const held = (await Page.open(note)).make(typing(" and eggs"))
    await agentDoes(note, intoTask("first", "task"))
    const made = history.length
    vi.spyOn(db, "transaction").mockImplementationOnce(() => {
      throw new Error("database is locked")
    })
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk" })
    expect(heard).toEqual([{ id: expect.any(String), by: ANN, block: null, text: " and eggs" }])
    // The record names what the note never got.
    await undone(note, made)
    expect(await words(note)).toEqual({ task: "milk" })
    await undone(note, history.length - 1)
    expect(await words(note)).toEqual({ task: "milk" })
  })

  /** The words the database has of a note, whatever is still only in memory. */
  const onDisk = (noteId: string): Record<string, string> => {
    const stored = storedParts(db, noteId)!
    const doc = new Y.Doc()
    for (const part of [...stored.state, ...stored.log]) Y.applyUpdate(doc, part)
    return Object.fromEntries(
      [...blocks(doc)].flatMap(([id, block]) => {
        const text = block.get("prop:text")
        return text instanceof Y.Text && text.length ? [[id, text.toString()]] : []
      }),
    )
  }

  /** Two people's words, each to be moved by a write of its own, when the change of kind arrives late. */
  async function twoWaiting() {
    const note = await fresh()
    const late = (await Page.open(note)).make((doc) => doc.transact(() => void intoTask("first", "task")(doc)))
    await apply(note, (await Page.open(note, BEN)).make(typing(" eggs")), BEN)
    await apply(note, (await Page.open(note, AGENT)).make(typing(" jam")), AGENT)
    vi.advanceTimersByTime(1_000)
    // What that set going is done before a test breaks the database.
    await note.stateVector(ANN)
    return { note, late }
  }

  it("commits a late update and everything that carries words over together, and tells of those after", async () => {
    const { note, late } = await twoWaiting()
    const heard: Record<string, string>[] = []
    note.listen({ changed: () => void heard.push(onDisk(note.id)) })
    await apply(note, late)
    const before = { first: "milk eggs jam" }
    const after = await words(note)
    expect(Object.keys(after)).toEqual(["task"])
    // The update is told at once, as typing is. By the time either write is heard of, all of it is on the disk.
    expect(heard).toEqual([before, after, after])
  })

  it("keeps the update and reports the words where the database fails halfway through", async () => {
    const { note, late } = await twoWaiting()
    const heard: Record<string, string>[] = []
    note.listen({ changed: async () => void heard.push(await words(note)) })
    const told: Unplaced[] = []
    for (const who of [BEN, AGENT]) note.listen({ unplaced: (items) => void told.push(...items) }, who)
    const real = db.transaction.bind(db)
    vi.spyOn(db, "transaction").mockImplementationOnce(((work: () => unknown) =>
      real(() => {
        work()
        throw new Error("disk full")
      })) as typeof db.transaction)
    await apply(note, late)
    expect(await words(note)).toEqual({ task: "milk" })
    expect(onDisk(note.id)).toEqual({ first: "milk eggs jam" })
    expect(heard).toHaveLength(1)
    expect(told.map(({ by, text }) => [by, text])).toEqual([[BEN, " eggs"], [AGENT, " jam"]])
    vi.advanceTimersByTime(2_000)
    expect(onDisk(note.id)).toEqual({ task: "milk" })
  })

  it("reports them too where the note cannot even be read again just then", async () => {
    const { note, late } = await twoWaiting()
    const told: Unplaced[] = []
    for (const who of [BEN, AGENT]) note.listen({ unplaced: (items) => void told.push(...items) }, who)
    const prepare = db.prepare.bind(db)
    let broken = false
    const reads = vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
      if (broken && source.startsWith("SELECT state FROM human_note_docs")) throw new Error("disk I/O error")
      return prepare(source)
    }) as typeof db.prepare)
    vi.spyOn(db, "transaction").mockImplementationOnce(() => {
      broken = true
      throw new Error("disk I/O error")
    })
    await apply(note, late)
    expect(told.map(({ by, text }) => [by, text])).toEqual([[BEN, " eggs"], [AGENT, " jam"]])
    reads.mockRestore()
    vi.advanceTimersByTime(5_000)
    expect(onDisk(note.id)).toEqual({ task: "milk" })
  })

  it.each([
    ["somebody else", BEN],
    ["the same person on another device, in an earlier change", ANN],
  ])("adds it to the record, so that undoing a late replacement gives the words of %s once", async (_who, typist) => {
    const note = await fresh()
    const cam = await Page.open(note)
    const held = cam.make((doc) => doc.transact(() => void intoTask("first", "task")(doc)))
    await apply(note, (await Page.open(note, typist)).make(typing(" and eggs")), typist)
    await apply(note, held)
    expect(await words(note)).toEqual({ task: "milk and eggs" })
    // Those words are not the replacement's own: they are carried by a hidden write, which has an entry of its own.
    expect(history).toHaveLength(3)
    const replacement = history.findIndex(({ record }) => record.carried?.length)
    expect(replacement).toBeGreaterThanOrEqual(0)
    await undone(note, replacement)
    expect(await words(note)).toEqual({ first: "milk and eggs" })
  })

  it("goes on past a write that fails, reports its words, and tells the record of the others only", async () => {
    await live.close()
    const completed: string[] = []
    live = testNotes(db, {
      afterUpdate: () => ({
        writes: [
          {
            by: BEN,
            write: () => {
              throw new Error("broken")
            },
            otherwise: [{ by: BEN, block: null, text: "lost" }],
          },
          { by: ANN, write: (copy) => (typing(" kept")(copy), { copies: [], replaced: [] }) },
        ],
        unplaced: [],
        complete: (doc) => (completed.push(textOf(doc, "first").toString()), {}),
      }),
    })
    const note = live.open(addNoteRow(db))
    const heard: Unplaced[] = []
    note.listen({ unplaced: (items) => void heard.push(...items) }, BEN)
    await (await Page.open(note)).send(note, (doc) =>
      doc.transact(() => {
        writeStart(doc)
        textOf(doc, "first").insert(0, "milk")
      }),
    )
    expect(heard).toEqual([{ id: expect.any(String), by: BEN, block: null, text: "lost" }])
    expect(completed).toEqual(["milk kept"])
  })
})

// A format named `__proto__` is refused at the door (`live-values.test.ts`), so none gets this far.
describe.each(["constructor", "toString"])("a mark named %s on words that arrive late", (key) => {
  const marked = (doc: Y.Doc): void => textOf(doc, "first").insert(4, " eggs", { [key]: 1 })
  const read = async (note: LiveNote, id: string): Promise<string[]> => marksIn(textOf(await loaded(note), id))

  it("goes with them, through undo and redo", async () => {
    const note = await fresh()
    const ann = await Page.open(note)
    ann.make((doc) => doc.transact(() => {
      marked(doc)
      textOf(doc, "first").insert(4, " two")
    }))
    const typed = marksIn(textOf(ann.doc, "first"))
    expect(typed.at(-1)).toBe(`s[${key}=1]`)
    await agentDoes(note, intoTask("first", "task"))
    const replacement = history.length - 1
    await apply(note, [await answer(note, ann)])
    expect(await read(note, "task")).toEqual(typed)
    await undone(note, history.length - 1)
    expect(await words(note)).toEqual({ task: "milk" })
    await undone(note, history.length - 1)
    expect(await read(note, "task")).toEqual(typed)
    await undone(note, replacement)
    expect(await read(note, "first")).toEqual(typed)
  })

  it("goes with them where the replacement is what arrives late", async () => {
    const note = await fresh()
    const cam = await Page.open(note)
    const held = cam.make((doc) => doc.transact(() => void intoTask("first", "task")(doc)))
    await apply(note, (await Page.open(note, BEN)).make(marked), BEN)
    const typed = await read(note, "first")
    await apply(note, held)
    expect(await read(note, "task")).toEqual(typed)
    await undone(note, history.findIndex(({ record }) => record.carried?.length))
    expect(await read(note, "first")).toEqual(typed)
  })
})
