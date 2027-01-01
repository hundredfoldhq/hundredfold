/**
 * When the sender of late words is taken to have seen a replacement (`forward-seen.ts`): an undo puts words back in
 * front of what a split moved, and they stay there only where something shows that its sender knew of the split.
 */
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { unitKey } from "../change-values.js"
import type { Author, LiveNote, LiveNotes } from "../live-types.js"
import { takenOut } from "../taken-out.js"
import { testNotes, writing } from "./in-process.js"
import { addNoteRow, addParagraph, blocks, children, diff, Page, PERSON, textOf, writeStart, yes } from "./live-world.js"

const ANN: Author = { person: "user:ann" }
const BEN: Author = { person: "user:ben" }

let live: LiveNotes
let db: ReturnType<typeof initDb>
beforeAll(() => {
  db = initDb()
  live = testNotes(db)
})
afterAll(async () => {
  await live.close()
  __closeDbForTest()
})

interface World {
  note: LiveNote
  ann: Page
  ben: Page
  /** What Ben's undo takes back, for a test that makes one without sending it. */
  manager: Y.UndoManager
  /** Ben's undo, sent. */
  undo: () => Promise<void>
  /** Brings a page up to date. */
  hear: (page: Page) => Promise<void>
  /** The words of each paragraph named, as the note has them. */
  says: (...ids: string[]) => Promise<(string | undefined)[]>
}

const textIn = (doc: Y.Doc, id: string): string | undefined => (blocks(doc).has(id) ? textOf(doc, id).toString() : undefined)

/** Ben has typed an X into the middle of "abcd" and erased it again. Ann's page has seen both. */
async function erased(): Promise<World> {
  const note = live.open(addNoteRow(db))
  await note.write(PERSON, writing((doc) => {
    writeStart(doc)
    return { result: addParagraph(doc, "one", "abcd") }
  }), yes, "made")
  const ann = await Page.open(note, ANN)
  const ben = await Page.open(note, BEN)
  const manager = new Y.UndoManager(blocks(ben.doc), { captureTimeout: 0, trackedOrigins: new Set([null]) })
  await ben.send(note, (doc) => textOf(doc, "one").insert(2, "X"))
  await ben.send(note, (doc) => textOf(doc, "one").delete(2, 1))
  const hear = async (page: Page): Promise<void> => page.receive(await diff(note, Y.encodeStateVector(page.doc)))
  await hear(ann)
  return {
    note, ann, ben, manager, hear,
    undo: async () => void (await ben.send(note, () => void manager.undo())),
    says: async (...ids) => {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, await diff(note))
      return ids.map((id) => textIn(doc, id))
    },
  }
}

/**
 * As the editor splits "one" after its first letter: into a new paragraph "two" directly after it, which is how the
 * records take its words for moved.
 */
const split = (doc: Y.Doc): void => doc.transact(() => {
  addParagraph(doc, "two", textOf(doc, "one").toString().slice(1))
  textOf(doc, "one").delete(1, 3)
  const list = children(doc, "note")
  list.delete(list.length - 1, 1)
  list.insert(list.toArray().indexOf("one") + 1, ["two"])
})

describe("words an undo puts back in front of what a split moved", () => {
  it.each([["at its end", 3], ["inside it", 1], ["at its start", 0]])(
    "stay where they are once their sender has typed in what was split off, %s", async (_where, at) => {
      const { note, ann, ben, hear, undo, says } = await erased()
      await ann.send(note, split)
      await hear(ben)
      await ben.send(note, (doc) => textOf(doc, "two").insert(at, "!"))
      await undo()
      await undo()
      expect(await says("one", "two")).toEqual(["aX", "bcd"])
      expect([textIn(ben.doc, "one"), textIn(ben.doc, "two")]).toEqual(["aX", "bcd"])
    })

  it("follow the copy where what shows it was typed only after them, in the same answer to a sync", async () => {
    const { note, ann, ben, manager, hear, says } = await erased()
    manager.undo()
    await ann.send(note, split)
    await hear(ben)
    textOf(ben.doc, "two").insert(textOf(ben.doc, "two").length, "!")
    await note.apply(Y.encodeStateAsUpdate(ben.doc), BEN)
    expect(await says("one", "two")).toEqual(["a", "bXcd!"])
  })

  it("stay where the one action that puts them back also removes a letter of what was split off", async () => {
    const { note, ann, ben, manager, hear, says } = await erased()
    await ann.send(note, split)
    await hear(ben)
    // As a page sends what one input event did: one update, marked as one action.
    const action = ben.make((doc) => {
      manager.undo()
      textOf(doc, "two").delete(2, 1)
    })
    await note.apply(Y.mergeUpdates(action), BEN, { oneAction: true, from: ben.connection })
    expect(await says("one", "two")).toEqual(["aX", "bc"])
  })

  it("stay where their sender has typed in an empty paragraph made after the split", async () => {
    const { note, ann, ben, hear, undo, says } = await erased()
    await ann.send(note, split)
    await ann.send(note, (doc) => void addParagraph(doc, "three", ""))
    await hear(ben)
    await ben.send(note, (doc) => textOf(doc, "three").insert(0, "!"))
    await undo()
    await undo()
    expect(await says("one", "two")).toEqual(["aX", "bcd"])
  })

  it("stay where what shows it went into a paragraph that has been removed since", async () => {
    const { note, ann, ben, manager, hear, says } = await erased()
    await ann.send(note, split)
    await ann.send(note, (doc) => void addParagraph(doc, "three", ""))
    await hear(ben)
    textOf(ben.doc, "three").insert(0, "!")
    manager.undo()
    manager.undo()
    // The note drops what is then typed into it: only the update still says what it named.
    await ann.send(note, (doc) => doc.transact(() => {
      children(doc, "note").delete(children(doc, "note").toArray().indexOf("three"), 1)
      blocks(doc).delete("three")
    }))
    await note.apply(Y.encodeStateAsUpdate(ben.doc), BEN)
    expect(await says("one", "two")).toEqual(["aX", "bcd"])
  })

  it("follow the copy where their sender had only seen what was written before the split", async () => {
    const { note, ann, ben, hear, undo, says } = await erased()
    await ann.send(note, (doc) => void addParagraph(doc, "three", "?"))
    await hear(ben)
    await ben.send(note, (doc) => textOf(doc, "three").insert(1, "."))
    await ann.send(note, split)
    await undo()
    await undo()
    expect(await says("one", "two")).toEqual(["a", "bXcd"])
  })
})

describe("what stands between a new character and its neighbours", () => {
  it("was not seen by its writer, though a later one of theirs was written beside it", () => {
    const [server, sender, other] = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
    // Of two written in one place unseen, the lower number comes first.
    server.clientID = 3
    sender.clientID = 2
    other.clientID = 1
    server.getText("words").insert(0, "ab")
    for (const doc of [sender, other]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
    other.getText("words").insert(1, "Q")
    sender.getText("words").insert(1, "F")
    const theirs = Y.encodeStateAsUpdate(other, Y.encodeStateVector(server))
    Y.applyUpdate(server, theirs)
    Y.applyUpdate(sender, theirs)
    sender.getText("words").insert(2, "G")
    const update = Y.encodeStateAsUpdate(sender, Y.encodeStateVector(server))
    const unseen: string[] = []
    server.on("afterTransaction", (tr) => unseen.push(...takenOut(tr, update).unseen))
    Y.applyUpdate(server, update)
    expect(server.getText("words").toString()).toBe("aQGFb")
    expect(unseen).toEqual([unitKey([1, 0])])
  })
})
