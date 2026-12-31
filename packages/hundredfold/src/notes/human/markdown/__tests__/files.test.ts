/** Files and pictures: how their lines are written, when they go, and what stays with a block that stays. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { addBlock } from "../build.js"
import { appendToNote, readNote, saveNote, writeNote, type WriteOptions } from "../index.js"
import { blockWith, idOf, note, options, person, read, stored, type Stored, textIn } from "./fixtures.js"

const at = (source: string) => options.fileAddress(source)
/** An attached file's line. A picture's address has no mark. */
const line = (name: string, source: string) => `![${name}](${at(source)}#file)`

const card = (doc: Y.Doc) => [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")!
const kids = (block: Stored) => block.get("sys:children") as Y.Array<string>
/** The page's top blocks, each by its words, its name or its caption. */
const page = (doc: Y.Doc): string[] =>
  kids(card(doc)).toArray().map((id) => {
    const block = stored(doc).get(id)!
    const flavour = String(block.get("sys:flavour")).slice("affine:".length)
    return `${flavour} ${String(block.get("prop:text") ?? block.get("prop:name") ?? block.get("prop:caption") ?? "")}`
  })

function add(doc: Y.Doc, holder: Stored, flavour: string, props: Record<string, unknown>, words?: string): Stored {
  const block = addBlock(doc, flavour, props)
  if (words !== undefined) block.set("prop:text", new Y.Text(words))
  kids(holder).push([idOf(block)])
  return block
}
const file = (doc: Y.Doc, source: string, name: string) =>
  add(doc, card(doc), "affine:attachment", { "prop:sourceId": source, "prop:name": name })

/** A note of "Intro", two attached files and "Zed". */
function two(): Y.Doc {
  const doc = note("Intro")
  file(doc, "src1", "a.pdf")
  file(doc, "src2", "b.pdf")
  add(doc, card(doc), "affine:paragraph", { "prop:type": "text" }, "Zed")
  return doc
}

describe("files and pictures", () => {
  it("writes a file as a picture is written, so that a link to it is a link", () => {
    const doc = two()
    expect(read(doc).markdown).toBe(`Intro\n\n${line("a.pdf", "src1")}\n\n${line("b.pdf", "src2")}\n\nZed`)
    saveNote(doc, read(doc), `${read(doc).markdown}\n\n[a.pdf](${at("src1")})`, options)
    expect(page(doc)).toEqual(["paragraph Intro", "attachment a.pdf", "attachment b.pdf", "paragraph Zed", "paragraph a.pdf"])
    expect(read(doc).markdown).toContain(`\n\n[a.pdf](${at("src1")})`)
  })

  it("keeps both files when their lines are joined", () => {
    const doc = two()
    const was = read(doc)
    const before = kids(card(doc)).toArray()
    saveNote(doc, was, was.markdown.replace(`)\n\n![b`, `)\n![b`), options)
    expect(kids(card(doc)).toArray()).toEqual(before)
  })

  it("adds a file for each of several lines written together", () => {
    const doc = two()
    appendToNote(doc, `${line("c.pdf", "src1")}\n${line("d.pdf", "src2")}`, options)
    expect(page(doc).slice(-2)).toEqual(["attachment c.pdf", "attachment d.pdf"])
  })

  it("keeps the file when a link to it is removed and its line renamed in one save", () => {
    const doc = two()
    const link = add(doc, card(doc), "affine:paragraph", { "prop:type": "text" }, "")
    textIn(link).insert(0, "linked", { link: at("src1") })
    const was = read(doc)
    const saved = saveNote(doc, was, was.markdown.replace(`\n\n[linked](${at("src1")})`, "").replace("a.pdf", "final.pdf"), options)
    expect(page(doc)).toEqual(["paragraph Intro", "attachment final.pdf", "attachment b.pdf", "paragraph Zed"])
    expect(saved.removed).toEqual([])
  })

  it.each([
    ["a link in a sentence", `see [the report](${at("src1")}) now`],
    ["its bare address", `it is at ${at("src1")} now`],
    ["code", `\`\`\`\n${at("src1")}\n\`\`\``],
  ])("keeps a file whose line became %s, and says so", (_, instead) => {
    const doc = two()
    const was = read(doc)
    const kept = idOf(blockWith(doc, "a.pdf", "prop:name"))
    const saved = saveNote(doc, was, was.markdown.replace(line("a.pdf", "src1"), instead), options)
    expect(stored(doc).has(kept)).toBe(true)
    expect(saved.broughtBack).toEqual([{ was: kept, now: kept }])
    expect(saved.removed).toEqual([])
  })

  it("takes out a file whose address is nowhere in what was sent, and says which", () => {
    const doc = two()
    const was = read(doc)
    const gone = idOf(blockWith(doc, "a.pdf", "prop:name"))
    const saved = saveNote(doc, was, was.markdown.replace(`\n\n${line("a.pdf", "src1")}`, ""), options)
    expect(stored(doc).has(gone)).toBe(false)
    expect(saved.removed).toEqual([{ id: gone, address: `${at("src1")}#file`, title: "a.pdf" }])
  })

  it("is not held by another file's longer address", () => {
    const doc = two()
    file(doc, "src10", "ten.pdf")
    const was = read(doc)
    saveNote(doc, was, was.markdown.replace(`\n\n${line("a.pdf", "src1")}`, ""), options)
    expect(page(doc)).toEqual(["paragraph Intro", "attachment b.pdf", "paragraph Zed", "attachment ten.pdf"])
  })

  it("keeps a card whose line is removed while its file is still named", () => {
    const full: WriteOptions = { fileAddress: (source) => `https://gateway.example/files/${source}` }
    const doc = new Y.Doc()
    writeNote(doc, { title: "Plan", markdown: "Intro\n\n```canvas\ncard a: Words\n```" }, full)
    const held = [...stored(doc).values()].find((block) => block.get("prop:displayMode") === "edgeless")!
    add(doc, held, "affine:attachment", { "prop:sourceId": "src1", "prop:name": "a.pdf" })
    const was = readNote(doc, full)
    const sent = `Intro\n\nsee ${full.fileAddress("src1")}\n\n\`\`\`canvas\n\`\`\``
    const saved = saveNote(doc, was, sent, full)
    expect(stored(doc).has(idOf(held))).toBe(true)
    expect(saved.broughtBack).toEqual([{ was: idOf(held), now: idOf(held) }])
  })
})

describe("a file whose other block stands when the save is done", () => {
  const picture = `![shot](${at("img1")})`
  const CARD = "\n\n```canvas\ncard a: Words\n```"
  const shot = (doc: Y.Doc, holder = card(doc)) => add(doc, holder, "affine:image", { "prop:sourceId": "img1", "prop:caption": "shot" })
  const pictures = (doc: Y.Doc) => [...stored(doc).values()].filter((block) => block.get("sys:flavour") === "affine:image")
  const cardText = (doc: Y.Doc) => Object.values(read(doc).cards).length && read(doc).markdown.split("```canvas")[1]

  /** "Intro", the picture `copies` times, and a card. */
  function shots(copies: number): Y.Doc {
    const doc = note(`Intro${CARD}`)
    for (let i = 0; i < copies; i++) shot(doc)
    return doc
  }
  const once = (text: string) => text.replace(`\n\n${picture}`, "")

  it("moves from the page to a card and back", () => {
    const doc = shots(1)
    let was = read(doc)
    let saved = saveNote(doc, was, once(was.markdown).replace(": Words", `: ${picture}`), options)
    expect(page(doc)).toEqual(["paragraph Intro"])
    expect(cardText(doc)).toContain(picture)
    expect(pictures(doc)).toHaveLength(1)
    expect(saved.broughtBack).toEqual([])
    expect(saved.removed).toEqual([])
    was = read(doc)
    saved = saveNote(doc, was, was.markdown.replace(`: ${picture}`, ": Words").replace("Intro", `Intro\n\n${picture}`), options)
    expect(page(doc)).toEqual(["paragraph Intro", "image shot"])
    expect(pictures(doc)).toHaveLength(1)
    expect(saved.broughtBack).toEqual([])
  })

  it("goes with the card whose line is removed", () => {
    const doc = note(`Intro${CARD}`)
    const held = [...stored(doc).values()].find((block) => block.get("prop:displayMode") === "edgeless")!
    shot(doc, held)
    const was = read(doc)
    const saved = saveNote(doc, was, `Intro\n\n${picture}\n\n\`\`\`canvas\n\`\`\``, options)
    expect(stored(doc).has(idOf(held))).toBe(false)
    expect(pictures(doc)).toHaveLength(1)
    expect(saved.broughtBack).toEqual([])
  })

  it("is one of two copies removed, which is not said: the picture is still there", () => {
    const doc = shots(2)
    const was = read(doc)
    const saved = saveNote(doc, was, once(was.markdown), options)
    expect(pictures(doc)).toHaveLength(1)
    expect(saved.removed).toEqual([])
    expect(saved.broughtBack).toEqual([])
  })

  it("leaves one where both lines are removed and a link to it stays", () => {
    const doc = shots(2)
    const was = read(doc)
    const saved = saveNote(doc, was, once(once(was.markdown)).replace("Intro", `Intro ${at("img1")}`), options)
    expect(pictures(doc)).toHaveLength(1)
    expect(saved.removed).toEqual([])
    expect(saved.broughtBack).toHaveLength(1)
  })

  it.each([
    ["removes the other", 1, (other: Y.Doc, id: string) => {
      kids(card(other)).delete(kids(card(other)).toArray().indexOf(id), 1)
      stored(other).delete(id)
    }],
    ["captions the one that goes", 2, (other: Y.Doc, id: string) => stored(other).get(id)!.set("prop:caption", "my shot")],
  ])("stays when somebody %s meanwhile", (name, left, act) => {
    const doc = shots(2)
    const was = read(doc)
    const [first, second] = pictures(doc).map(idOf)
    const order = kids(card(doc)).toArray()
    const [upper, lower] = order.indexOf(first) < order.indexOf(second) ? [first, second] : [second, first]
    const other = person(doc)
    // The second line is the one the writer removes.
    act(other.doc, name === "removes the other" ? upper : lower)
    other.send()
    const saved = saveNote(doc, was, once(was.markdown), options)
    expect(pictures(doc)).toHaveLength(left)
    expect(stored(doc).has(lower)).toBe(true)
    expect(saved.removed).toEqual([])
    expect(saved.broughtBack).toEqual([{ was: lower, now: lower }])
  })
})

describe("a block that stays", () => {
  it("keeps everything under it, empty lines and what the writer removed with it", () => {
    const doc = note("- Parent line\n  - Child line\n\nZed")
    const parent = blockWith(doc, "Parent line")
    const empty = add(doc, parent, "affine:paragraph", { "prop:type": "text" }, "")
    const was = read(doc)
    textIn(parent).insert(textIn(parent).length, " typed")
    saveNote(doc, was, "Zed", options)
    expect(kids(parent).toArray()).toHaveLength(2)
    expect(stored(doc).has(idOf(empty))).toBe(true)
    expect(read(doc).markdown).toBe("- Parent line typed\n  - Child line\n\nZed")
  })

  it("stays where it is when what the writer put it under has been removed", () => {
    const doc = note("Intro\n\n- Parent item\n- Existing line")
    const was = read(doc)
    const other = person(doc)
    const list = kids(card(other.doc))
    list.delete(list.toArray().indexOf(idOf(blockWith(other.doc, "Parent item"))), 1)
    stored(other.doc).delete(idOf(blockWith(other.doc, "Parent item")))
    add(other.doc, card(other.doc), "affine:paragraph", { "prop:type": "text" }, "Added later")
    other.send()
    saveNote(doc, was, was.markdown.replace("- Existing line", "  - Existing line"), options)
    expect(page(doc)).toEqual(["paragraph Intro", "list Existing line", "paragraph Added later"])
  })

  it("has a new line put after the line before it, not after what somebody added since", () => {
    const doc = note("Intro\n\n- Parent item")
    const was = read(doc)
    const other = person(doc)
    const parent = idOf(blockWith(other.doc, "Parent item"))
    kids(card(other.doc)).delete(kids(card(other.doc)).toArray().indexOf(parent), 1)
    stored(other.doc).delete(parent)
    add(other.doc, card(other.doc), "affine:paragraph", { "prop:type": "text" }, "Added later")
    other.send()
    saveNote(doc, was, `${was.markdown}\n  - Agent child\n\nAgent closing`, options)
    expect(page(doc)).toEqual(["paragraph Intro", "list Agent child", "paragraph Agent closing", "paragraph Added later"])
  })
})

const full: WriteOptions = { fileAddress: (source) => `https://gateway.example/files/${source}` }
const media = (doc: Y.Doc) =>
  [...stored(doc).values()]
    .filter((block) => ["affine:image", "affine:attachment"].includes(block.get("sys:flavour") as string))
    .map((block) => `${String(block.get("sys:flavour")).slice(7)} ${String(block.get("prop:name") ?? block.get("prop:caption"))} ${String(block.get("prop:sourceId"))}`)
    .sort()

describe("one source as both a picture and an attached file", () => {
  /** "Intro", then the source as a picture and as a file. */
  function both(with_: WriteOptions = options): Y.Doc {
    const doc = new Y.Doc()
    writeNote(doc, { title: "Plan", markdown: "Intro" }, with_)
    add(doc, card(doc), "affine:image", { "prop:sourceId": "abc", "prop:caption": "the picture" })
    add(doc, card(doc), "affine:attachment", { "prop:sourceId": "abc", "prop:name": "shot.png" })
    return doc
  }

  it("says in the address which each line is, and rewords the one reworded", () => {
    const doc = both()
    const was = read(doc)
    expect(was.markdown).toBe(`Intro\n\n![the picture](${at("abc")})\n\n${line("shot.png", "abc")}`)
    const before = kids(card(doc)).toArray()
    saveNote(doc, was, was.markdown.replace("the picture", "a better caption"), options)
    expect(kids(card(doc)).toArray()).toEqual(before)
    expect(media(doc)).toEqual(["attachment shot.png abc", "image a better caption abc"])
  })

  it("takes out the file while the picture stays", () => {
    const doc = both()
    const was = read(doc)
    const saved = saveNote(doc, was, was.markdown.replace(`\n\n${line("shot.png", "abc")}`, ""), options)
    expect(media(doc)).toEqual(["image the picture abc"])
    expect(saved).toEqual({ broughtBack: [], removed: [] })
  })

  it.each([["a path", options], ["a full URL", full]])("loses nothing when the mark is dropped, the address being %s", (_, with_) => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "Plan", markdown: "Intro" }, with_)
    const held = add(doc, card(doc), "affine:attachment", { "prop:sourceId": "abc", "prop:name": "a.pdf" })
    const was = readNote(doc, with_)
    const saved = saveNote(doc, was, was.markdown.replace("#file", ""), with_)
    expect(media(doc)).toEqual(["attachment a.pdf abc"])
    expect(saved.broughtBack).toEqual([{ was: idOf(held), now: idOf(held) }])
    expect(readNote(doc, with_).markdown).toContain(`a.pdf](${with_.fileAddress("abc")}`)
  })
})

describe("a picture from the internet", () => {
  it.each([
    ["https://example.com/pic.png", "https://example.com/pic.png?w=200"],
    ["https://example.com/pic", "https://example.com/pic.png"],
    ["https://example.com/a", "https://example.com/a/large"],
    ["https://example.com/a.png", "https://example.com/a.png#x"],
    ["https://example.com/a.png?id=1", "https://example.com/a.png?id=1&s=2"],
  ])("goes when its address is changed from %s to %s", (from, to) => {
    const doc = note(`Intro\n\n![chart](${from})\n\nZed`)
    const was = read(doc)
    const saved = saveNote(doc, was, was.markdown.replace(from, to), options)
    expect(media(doc)).toEqual([`image chart ${to}`])
    expect(saved.removed.map((one) => one.address)).toEqual([from])
  })

  it("goes when its line goes, though a link still has its address", () => {
    const doc = note("Intro\n\n![chart](https://example.com/a)\n\n[docs](https://example.com/a)")
    const was = read(doc)
    const saved = saveNote(doc, was, was.markdown.replace("\n\n![chart](https://example.com/a)", ""), options)
    expect(media(doc)).toEqual([])
    expect(saved.broughtBack).toEqual([])
    expect(saved.removed).toHaveLength(1)
  })
})

describe("a save after somebody has moved or taken out lines", () => {
  it.each([
    ["zero\n\none\n\ntwo\n\nthree\n\nfour", "four, reworded\n\n```canvas\ncard a: a new card\n```", "one", "three", ["four, reworded"]],
    ["- one\n- two\n\nZed", "Zed changed\n\nand a new line", "one", "two", ["Zed changed", "and a new line"]],
  ])("goes through when an emptied line is under a block that is removed: %j", (markdown, sent, empty, under, left) => {
    const doc = note(markdown)
    const was = read(doc)
    const other = person(doc)
    const moved = blockWith(other.doc, empty)
    const target = blockWith(other.doc, under)
    const list = kids(card(other.doc))
    textIn(moved).delete(0, textIn(moved).length)
    list.delete(list.toArray().indexOf(idOf(moved)), 1)
    kids(target).push([idOf(moved)])
    other.send()
    saveNote(doc, was, sent, options)
    expect(read(doc).markdown.split("\n\n```canvas")[0]).toBe(left.join("\n\n"))
  })

  it.each([
    ["the line before", "- a\n- b\n- c\n- d", "b", "- a\n- b\n  - c\n- new\n- d", "- a\n- c\n- new\n- d"],
    ["the line before, moved under one that is gone", "intro\n\n- a\n- b", "a", "intro\n\n- a\n  - b\n- new", "intro\n\n- b\n- new"],
  ])("puts a new line after %s, though that stayed where it was", (_, markdown, gone, sent, now) => {
    const doc = note(markdown)
    const was = read(doc)
    const other = person(doc)
    const id = idOf(blockWith(other.doc, gone))
    kids(card(other.doc)).delete(kids(card(other.doc)).toArray().indexOf(id), 1)
    stored(other.doc).delete(id)
    other.send()
    saveNote(doc, was, sent, options)
    expect(read(doc).markdown).toBe(now)
  })
})
