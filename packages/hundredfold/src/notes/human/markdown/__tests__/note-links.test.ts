import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { readNote, saveNote, writeNote } from "../index.js"

const files = { addressOf: (source: string) => source } as never
const ID = "abcdefghij123456"
const OTHER = "zyxwvutsrq654321"
const chip = (id = ID, block = "") => `[](/notes/people/${id}${block} "note")`

const made = (markdown: string): Y.Doc => {
  const doc = new Y.Doc()
  writeNote(doc, { title: "Links", markdown }, files)
  return doc
}

const read = (doc: Y.Doc) => readNote(doc, files)

const deltas = (doc: Y.Doc) => [...doc.getMap<Y.Map<unknown>>("blocks").values()]
  .flatMap((block) => {
    const text = block.get("prop:text")
    return text instanceof Y.Text && text.length ? [text.toDelta()] : []
  })

const linked = (id = ID, block = "") => ({ insert: " ", attributes: { link: `/notes/people/${id}${block}` } })

describe("a link that shows its note's title, as Markdown", () => {
  it.each([
    ["in a sentence", `See [](people/${ID}.md "note") today`, `See ${chip()} today`],
    ["alone on its line", `[](people/${ID}.md)`, chip()],
    ["with words that are not read", `[Any words](people/${ID}.md "note")`, chip()],
    ["two side by side", `${chip()}${chip()}`, `${chip()}${chip()}`],
    ["to a block", `[](people/${ID}.md#a1_B-2 "note")`, chip(ID, "#a1_B-2")],
    ["in a list item", `- [](people/${ID}.md "note")`, `- ${chip()}`],
    ["in a heading", `## [](people/${ID}.md "note")`, `## ${chip()}`],
    ["in a table", `| a | b |\n| --- | --- |\n| [](people/${ID}.md "note") | c |`, `| a | b |\n| --- | --- |\n| ${chip()} | c |`],
    ["after an exclamation mark", `Wow\\![](people/${ID}.md "note")`, `Wow\\!${chip()}`],
  ])("comes back %s", (_how, sent, written) => {
    const doc = made(sent)
    const first = read(doc).markdown
    expect(first).toBe(written)
    const again = made(first)
    expect(read(again).markdown).toBe(first)
    expect(deltas(again)).toEqual(deltas(doc))
  })

  it("is one space that carries the address, each on its own", () => {
    expect(deltas(made(`[](people/${ID}.md "note")`))).toEqual([[linked()]])
    expect(deltas(made(`a ${chip()}${chip()} b`))[0]).toEqual([
      { insert: "a " }, { insert: "  ", attributes: { link: `/notes/people/${ID}` } }, { insert: " b" },
    ])
  })

  it("stays through a save that changes the words round it, or nothing", () => {
    const doc = made(`Before ${chip()} after\n\n${chip(OTHER)}`)
    const was = read(doc)
    const state = Y.encodeStateVector(doc)
    saveNote(doc, was, was.markdown, files)
    expect(Y.encodeStateVector(doc)).toEqual(state)
    saveNote(doc, was, was.markdown.replace("Before", "Ahead of"), files)
    expect(read(doc).markdown).toBe(`Ahead of ${chip()} after\n\n${chip(OTHER)}`)
  })

  it("can be pointed at another note, and taken out", () => {
    const doc = made(`${chip()}\n\nkeep`)
    const was = read(doc)
    saveNote(doc, was, `${chip(OTHER)}\n\nkeep`, files)
    expect(deltas(doc)).toEqual([[linked(OTHER)], [{ insert: "keep" }]])
    saveNote(doc, read(doc), "keep", files)
    expect(deltas(doc)).toEqual([[{ insert: "keep" }]])
  })

  it("is kept in a card on the canvas", () => {
    const doc = made(`page\n\n\`\`\`canvas\ncard one: see ${chip()}\n\`\`\``)
    expect(read(doc).markdown).toContain(`: see ${chip()}`)
  })

  it("leaves a link with words a link with words", () => {
    const doc = made(`[my words](people/${ID}.md#b1)`)
    expect(deltas(doc)).toEqual([[{ insert: "my words", attributes: { link: `/notes/people/${ID}#b1` } }]])
    expect(read(doc).markdown).toBe(`[my words](/notes/people/${ID}#b1)`)
  })

  it("reads a link to an agents' note by its file", () => {
    const doc = made("[team/plan.md](knowledge/team/plan.md)")
    expect(deltas(doc)).toEqual([[{ insert: "team/plan.md", attributes: { link: "/notes/all/n/team/plan" } }]])
    expect(deltas(made("[x](knowledge/../secrets.md)"))).toEqual([[{ insert: "[x](knowledge/../secrets.md)" }]])
  })
})
