/**
 * A save of many lines must not go through the whole table or list once for each of them. Counted rather than timed,
 * so that it says the same on any machine.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { blocksOf, flavourOf, tableShape } from "../note.js"
import { readNote, saveNote, writeNote } from "../index.js"
import { writeInline } from "../write-inline.js"

const files = { fileAddress: (source: string) => `/files/${source}` }
const LINES = 400

const lines = (from: number, count: number, line: (i: number) => string): string[] =>
  Array.from({ length: count }, (_, i) => line(from + i))

/** Writes the lines as a note, saves them changed, and gives what the note then reads as. */
function save(before: string[], after: string[], counting: () => void): string {
  const doc = new Y.Doc()
  writeNote(doc, { title: "t", markdown: before.join("\n") }, files)
  const read = readNote(doc, files)
  counting()
  saveNote(doc, read, after.join("\n"), files)
  vi.restoreAllMocks()
  return readNote(doc, files).markdown
}

describe("the work of a save of many lines", () => {
  afterEach(() => void vi.restoreAllMocks())

  it("goes through what a table holds a few times, however many rows go and come", () => {
    const head = ["| A |", "| --- |"]
    const row = (i: number): string => `| row ${i} |`
    const after = [...head, ...lines(0, LINES / 2, row), ...lines(LINES, LINES, row)]
    let reads = (): number => 0
    const saved = save([...head, ...lines(0, LINES, row)], after, () => {
      const spy = vi.spyOn(Y.Map.prototype, "keys")
      reads = () => spy.mock.calls.length
    })

    expect(saved).toBe(after.join("\n"))
    expect(reads()).toBeLessThan(LINES / 10)
  })

  it("places new list lines without going through the whole list for each", () => {
    const item = (i: number): string => `- item ${i}`
    const old = lines(0, LINES, item)
    const after = [...old.slice(0, LINES / 2), ...lines(LINES, LINES, item), ...old.slice(LINES / 2)]
    let gone = 0
    const saved = save(old, after, () => {
      const toArray = Y.Array.prototype.toArray
      vi.spyOn(Y.Array.prototype, "toArray").mockImplementation(function (this: Y.Array<unknown>) {
        gone += this.length
        return toArray.call(this)
      })
    })

    expect(saved).toBe(after.join("\n"))
    // A handful of passes over the note as it ends up, and not one for each new line.
    expect(gone).toBeLessThan(20 * after.length)
  })
})

describe("a row taken out of a table", () => {
  it("goes altogether, also where its id holds a dot", () => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "t", markdown: "| A |\n| --- |\n| one |\n| two |" }, files)
    const table = [...blocksOf(doc).values()].find((block) => flavourOf(block) === "affine:table")!
    const old = tableShape(table).rows.at(-1)!
    for (const key of [...table.keys()].filter((name) => name.includes(old))) {
      const value = table.get(key)
      table.delete(key)
      table.set(key.replace(old, "a.b"), value instanceof Y.Text ? new Y.Text(value.toString()) : value)
    }
    const read = readNote(doc, files)

    saveNote(doc, read, "| A |\n| --- |\n| one |", files)

    expect(readNote(doc, files).markdown).toBe("| A |\n| --- |\n| one |")
    expect([...table.keys()].filter((name) => name.includes("a.b"))).toEqual([])
  })
})

describe("a check made once", () => {
  it("is not taken for a note that has other files", () => {
    const link = [{ insert: "the plan", attributes: { link: "/files/once" } }]
    const own = writeInline(link, { isNoteFile: () => true })
    const other = writeInline(link, { isNoteFile: () => false })

    expect(own).toBe("[the plan](/files/once)")
    expect(other).not.toBe(own)
    expect(writeInline(link, { isNoteFile: () => true })).toBe(own)
    expect(writeInline(link, { isNoteFile: () => false })).toBe(other)
  })
})
