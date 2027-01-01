/**
 * Words reported as put nowhere that their typist's own split, join or change of kind, already on its way, then puts in
 * the note: the report is taken back.
 */
import * as Y from "yjs"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import type { LiveNote, LiveNotes } from "../live-types.js"
import { testNotes, writing } from "./in-process.js"
import { addNoteRow, addParagraph, blocks, children, Page, PERSON, textOf, writeStart, yes } from "./live-world.js"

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

/** Two pages of one person on a note, and the block one removes while the other types in it. */
async function lateTyping(): Promise<{ note: LiveNote; page: Page }> {
  const note = live.open(addNoteRow(db))
  await note.write(PERSON, writing((doc) => {
    writeStart(doc)
    return { result: addParagraph(doc, "second", "ab") }
  }), yes, "made")
  const remover = await Page.open(note)
  const page = await Page.open(note)
  await remover.send(note, (doc) => doc.transact(() => {
    children(doc, "note").delete(children(doc, "note").toArray().indexOf("second"), 1)
    blocks(doc).delete("second")
  }))
  await page.send(note, (doc) => textOf(doc, "second").insert(2, "XY"))
  return { note, page }
}

const offered = (note: LiveNote): string[] => note.unplaced(PERSON, yes, "")!.map((one) => one.text)

/** As the editor splits: what is after the cut leaves the block and is written again in a new one. */
const splitAt = (at: number) => (doc: Y.Doc): void => doc.transact(() => {
  const text = textOf(doc, "second")
  addParagraph(doc, "third", text.toString().slice(at))
  text.delete(at, text.length - at)
})

describe("a report of words put nowhere", () => {
  it("is taken back when their typist's split, already on its way, puts them in the note", async () => {
    const { note, page } = await lateTyping()
    expect(offered(note)).toEqual(["XY"])
    await page.send(note, splitAt(2))
    expect(offered(note)).toEqual([])
    note.release()
  })

  it("keeps what of it the split did not take", async () => {
    const { note, page } = await lateTyping()
    await page.send(note, splitAt(3))
    expect(offered(note)).toEqual(["X"])
    await page.send(note, (doc) => textOf(doc, "second").delete(2, 1))
    expect(offered(note)).toEqual([])
    note.release()
  })

  it("keeps the later of two stretches where the earlier is taken out", async () => {
    const { note, page } = await lateTyping()
    // What is typed elsewhere between them takes ids too, so that the report is of two stretches.
    await page.send(note, (doc) => doc.transact(() => {
      textOf(doc, "second").insert(4, "ZZ")
      textOf(doc, "first").insert(0, "-")
      textOf(doc, "second").insert(0, "QR")
    }))
    const report = (): string[] => offered(note).filter((text) => text !== "XY")
    expect(report()).toEqual(["ZZQR"])
    await page.send(note, (doc) => textOf(doc, "second").delete(6, 2))
    expect(report()).toEqual(["QR"])
    note.release()
  })

  it("stays through an answer to a sync, which names what was deleted and does not say who did", async () => {
    const { note, page } = await lateTyping()
    textOf(page.doc, "second").delete(2, 2)
    await note.apply(Y.encodeStateAsUpdate(page.doc), PERSON)
    expect(offered(note)).toEqual(["XY"])
    note.release()
  })
})
