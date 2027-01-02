import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { exportNote } from "../export.js"
import { namer, plainName } from "../export-names.js"
import { readNote, writeNote } from "../index.js"

const FILES = { fileAddress: (source: string) => `/files/${source}` }

/** Every kind of Markdown a note holds, in words of no two alike. */
const NOTES: Record<string, string> = {
  headings: "# Apple\n\n## Banana\n\nCherry *damson* **elder** ~~fig~~ `grape` [hazel](https://example.test/kiwi)\n",
  lists: "- lemon\n  1. mango\n  2. nectarine\n- [x] olive\n- [ ] papaya\n\n  quince under an item\n",
  quotes: "> raspberry\n> sloe\n>\n> - tamarind in a quote\n\n---\n",
  code: "```ts\nconst ugli = 'vanilla'\n```\n\n```app\nmeal-prep/freezer\n```\n",
  table: "| walnut | yam |\n| --- | --- |\n| zucchini | apricot \\| bilberry |\n",
  kept: "<div>cranberry</div>\n\nA footnote[^1] and $maths$\n\n[^1]: date\n\n> | elderflower |\n> | --- |\n> | feijoa |\n",
  canvas: "gooseberry\n\n```canvas\ncard a1: huckleberry\\nilama\ncard b2: - jujube\narrow page -> a1: kumquat\narrow a1 -> b2: lychee\n```\n",
  long: Array.from({ length: 400 }, (_, at) => `Paragraph ${at} about mulberry${at} and plantain${at}.`).join("\n\n"),
}

const words = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)

describe("the Markdown of an export", () => {
  it.each(Object.entries(NOTES))("has every word of the page and the canvas: %s", (_name, text) => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "Harvest", markdown: text }, FILES)
    const { markdown, files } = exportNote(doc, "Harvest", [], FILES)
    expect(files).toEqual([])
    expect(markdown.startsWith("# Harvest\n\n")).toBe(true)
    const held = words(markdown)
    for (const word of words(readNote(doc, FILES).markdown)) expect(held).toContain(word)
    // A card's name in the text sent is the writer's own, and the note gives it another.
    for (const word of words(text).filter((one) => !/^[ab][12]$/.test(one))) expect(held).toContain(word)
  })

  it("is what an agent reads, under the title, where the note has no files", () => {
    for (const text of Object.values(NOTES)) {
      const doc = new Y.Doc()
      writeNote(doc, { title: "Harvest", markdown: text }, FILES)
      expect(exportNote(doc, "Harvest", [], FILES).markdown).toBe(`# Harvest\n\n${readNote(doc, FILES).markdown}\n`)
    }
  })

  it("leaves the document as it was", () => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "Harvest", markdown: NOTES.canvas! }, FILES)
    const before = Y.encodeStateAsUpdate(doc)
    exportNote(doc, "Harvest", [], FILES)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })
})

describe("the names of an export's files", () => {
  it.each([
    ["../../etc/passwd", "etc-passwd"],
    ["C:\\Users\\me\\a.png", "C-Users-me-a.png"],
    ["..", "file"],
    [".hidden", "hidden"],
    ["ends with a dot.", "ends-with-a-dot"],
    ["CON", "_CON"],
    ["lpt1.txt", "_lpt1.txt"],
    ["console.png", "console.png"],
    ["a<b>c:d\"e|f?g*h#i%j.png", "a-b-c-d-e-f-g-h-i-j.png"],
    ["Überraschung 東京.jpeg", "Überraschung-東京.jpeg"],
    ["tab\there\u0000.txt", "tab-here.txt"],
    ["", "file"],
  ])("makes %j plain", (wanted, name) => {
    expect(plainName(wanted, "file")).toBe(name)
  })

  it("cuts a long one by characters, keeping what it is opened by", () => {
    const name = plainName(`${"🍎".repeat(5)}${"ä".repeat(200)}.webp`, "file")
    expect(Array.from(name).length).toBeLessThanOrEqual(80)
    expect(name.endsWith(".webp")).toBe(true)
    // No half of a character pair is left behind.
    expect(name).not.toMatch(/\p{Surrogate}/u)
  })

  it("gives a second of the same name a number, however a disk compares them", () => {
    const name = namer()
    expect(name("pictures", "Photo.png", "image/png")).toBe("pictures/Photo.png")
    expect(name("pictures", "photo.PNG", "image/png")).toBe("pictures/photo-2.PNG")
    expect(name("pictures", "photo", "image/png")).toBe("pictures/photo-3.png")
    expect(name("files", "photo.png", "application/octet-stream")).toBe("files/photo.png")
    expect(name("pictures", "blob", "image/jpeg")).toBe("pictures/blob.jpg")
  })
})
