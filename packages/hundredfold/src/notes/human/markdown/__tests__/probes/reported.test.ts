/** The cases a review found or tried by hand. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { loadBlockSuite } from "../../../__tests__/blocksuite.js"
import { addBlock } from "../../build.js"
import { BrokenNoteError, saveNote, writeNote } from "../../index.js"
import { blockWith, idOf, missing, note, options, person, read, type Stored, stored, textIn } from "../fixtures.js"
import { within } from "../steps.js"

const WRITTEN: Record<string, string> = {
  "cell pipe unescaped": "| Command | Meaning |\n| --- | --- |\n| ps aux | grep node | find the process |",
  "cell pipe in code span": "| Command | Meaning |\n| --- | --- |\n| `ps | grep` | find the process |",
  "extra cell": "| A | B |\n| --- | --- |\n| 1 | 2 | 3 surplus |",
  "url pipe in cell": "| A |\n| --- |\n| https://a.example/x\\|y |",
  "footnote def in list": "- item[^1]\n\n  [^1]: the footnote words",
  "footnote def used": "item[^1]\n\n[^1]: the footnote words",
  "ref with disallowed": "[doc][1]\n\n[1]: file:///etc/words",
  "ref used by shortcut": "See [docs] now.\n\n[docs]: ./relative/path-words.md",
  "unused def in list": "- x\n\n  [zz]: http://unused.example/words",
  "def shadow": "[a]\n\n[a]: http://first.example/one\n[a]: http://second.example/two",
  "image ref relative": "![shot][s]\n\n[s]: ./img/screenshot-words.png",
  "html comment": "before <!-- hidden words --> after",
  "html block": "<details>\n<summary>words here</summary>\nmore words\n</details>",
  "autolink": "<http://a.example/words>",
  "email autolink": "<someone@a.example>",
  "setext": "Title words\n===\n\nbody",
  "hard break": "line one\\\nline two",
  "entity": "a &amp; b &copy; c",
  "indented code": "text\n\n    indented words\n",
  "task in quote": "> - [ ] quoted task words",
  "empty link text": "see [](http://a.example/words) end",
  "nested image in link": "[![badge words](http://a.example/b.png)](http://a.example/target-words)",
  "linked picture alone": "[![](http://a.example/b.png)](http://a.example/target-words)",
  "code with info": "```js title=\"words here\"\nx\n```",
  "heading with trailing hashes": "## C# and F#",
  "list start": "7) seventh words\n8) eighth",
  "def in footnote": "x[^a]\n\n[^a]: see [b][c]\n\n[c]: http://c.example/words",
  "multi def title": "[a][b]\n\n[b]: http://a.example \"title words\"",
}

const ADDRESSES = [
  "Set BASE_URL=http://localhost:PORT first", "url:http://127.0.0.1:{port}/x", "[www.example.com|Home]", "Mirror|http://a.example|b",
  "path=\"http://host:<port>\"", "-http://localhost:$PORT", "see:http://localhost:XXXX", "PROXY=http://user:pass@host:port",
  "DATABASE=http://db:${DB_PORT}", "[http://localhost:PORT]", "<http://localhost:PORT>", "`x`=http://h:p",
]

const kids = (block: Stored) => block.get("sys:children") as Y.Array<string>
const pageCard = (doc: Y.Doc) => [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")!

/** Puts a block at the end of a holder. */
function add(doc: Y.Doc, holder: Stored, flavour: string, props: Record<string, unknown>, text?: string): Stored {
  const block = addBlock(doc, flavour, props)
  if (text !== undefined) block.set("prop:text", new Y.Text(text))
  kids(holder).push([idOf(block)])
  return block
}

function move(doc: Y.Doc, id: string, to: Stored, at?: number): void {
  const from = [...stored(doc).values()].find((block) => kids(block).toArray().includes(id))!
  kids(from).delete(kids(from).toArray().indexOf(id), 1)
  kids(to).insert(at ?? kids(to).length, [id])
}

const orphans = (doc: Y.Doc): string[] => {
  const listed = new Set([...stored(doc).values()].flatMap((block) => kids(block).toArray()))
  return [...stored(doc).values()].filter((block) => block.get("sys:flavour") !== "affine:page" && !listed.has(idOf(block))).map(idOf)
}

describe("Markdown an agent might write", () => {
  // An entity is read as the character it names, which is all it says.
  it.each(Object.entries(WRITTEN).filter(([name]) => name !== "entity"))("keeps every word of %s", (name, markdown) => {
    const doc = note("Intro")
    saveNote(doc, read(doc), `Intro\n\n${markdown}`, options)
    const now = read(doc).markdown
    if (name === "def shadow") {
      // Both addresses are there: one in the link, one kept as written.
      expect(now).toContain("http://first.example/one")
      expect(now).toContain("http://second.example/two")
    } else expect(missing(markdown, now)).toEqual([])
  })
})

describe("words that look like addresses", () => {
  it.each(ADDRESSES)("are saved by an agent and read when a person types them: %s", (line) => {
    const agent = note("Intro")
    saveNote(agent, read(agent), `Intro\n\n${line}`, options)
    expect(() => read(agent)).not.toThrow()
    const doc = note("PH")
    const text = textIn(blockWith(doc, "PH"))
    text.delete(0, 2)
    text.insert(0, line)
    expect(() => read(doc)).not.toThrow()
  })
})

const WHERE = [
  ["a full address", "https://files.example/report.pdf", "https://files.example/report.pdf", true],
  ["a relative address", "src1", "/api/human-notes/n1/files/src1", false],
] as const
const SHAPES = [["paragraph", "PH"], ["quote", "> PH"], ["bullet", "- PH"], ["heading", "## PH"]] as const
const LINE = "[the quarterly figures]"
const EDITS: [string, (markdown: string, address: string) => string][] = [
  ["rewords it", (markdown) => markdown.replace(LINE, "[the quarterly figures and forecast]")],
  ["adds words round it", (markdown, address) => markdown.replace(`${LINE}(${address})`, `See ${LINE}(${address}) before Friday`)],
  ["moves it to the top", (markdown) => {
    const line = markdown.split("\n").find((one) => one.includes(LINE))!
    return `${line}\n\n${markdown.replace(`${line}\n\n`, "")}`
  }],
  ["removes it", (markdown) => markdown.replace(/^.*\[the quarterly figures\].*\n\n/m, "")],
  ["replaces it with words", (markdown) => markdown.replace(/^(.*)\[the quarterly figures\]\([^)]*\)/m, "$1Figures moved to the wiki")],
]

describe.each(WHERE)("a person's line that only links to a note file at %s", (_name, source, address, asLink) => {
  it.each(SHAPES.flatMap(([shape, markdown]) => EDITS.map(([edit, change]) => [shape, edit, markdown, change] as const)))(
    "stays a %s when the agent %s",
    (_shape, _edit, markdown, change) => {
      const doc = note(`Intro\n\n${markdown}\n\nZed`)
      add(doc, pageCard(doc), "affine:attachment", { "prop:sourceId": source, "prop:name": "report.pdf" })
      const text = textIn(blockWith(doc, "PH"))
      text.delete(0, 2)
      // Where the editor cannot hold the address as a link, the person has typed the Markdown.
      if (asLink) text.insert(0, "the quarterly figures", { link: address })
      else text.insert(0, `${LINE}(${address})`)
      const was = read(doc)
      const sent = change(was.markdown, address)
      const saved = saveNote(doc, was, sent, options)
      expect(saved.broughtBack).toEqual([])
      expect(read(doc).markdown).toBe(sent)
    },
  )
})

describe("cases from a review", () => {
  it("removes an item and its sub-item, and the empty line under them that was never shown", () => {
    const doc = note("- Parent line\n  - Child line\n\nZed")
    const hidden = idOf(add(doc, blockWith(doc, "Child line"), "affine:paragraph", { "prop:type": "text" }, ""))
    const was = read(doc)
    expect(saveNote(doc, was, was.markdown.replace(/- Parent line[\s\S]*?(?=Zed)/, ""), options).broughtBack).toEqual([])
    expect(read(doc).markdown).toBe("Zed")
    expect(stored(doc).has(hidden)).toBe(false)
  })

  it("keeps an empty line somebody has written in since, under an item that goes", () => {
    const doc = note("- Parent line\n\nZed")
    const hidden = add(doc, blockWith(doc, "Parent line"), "affine:paragraph", { "prop:type": "text" }, "")
    const was = read(doc)
    textIn(hidden).insert(0, "typed meanwhile")
    saveNote(doc, was, "Zed", options)
    expect(read(doc).markdown).toContain("typed meanwhile")
  })

  it.each([
    ["empty", { "prop:type": "bulleted" }, ""],
    ["numbered 5", { "prop:type": "numbered", "prop:order": 5 }, "fifth"],
  ])("writes a sub-item that is %s after a picture so that both are read as they are", (_name, props, text) => {
    const doc = note("- Words here\n\n  ![cap](https://a.example/p.png)\n\nZed")
    add(doc, blockWith(doc, "Words here"), "affine:list", props, text)
    const was = read(doc)
    const blocks = stored(doc).size
    saveNote(doc, was, was.markdown.replace("Zed", "Zed again"), options)
    expect(stored(doc).size).toBe(blocks)
    expect(read(doc).markdown).toBe(was.markdown.replace("Zed", "Zed again"))
  })

  it("removes the line the agent removed, and leaves what somebody has indented under it", () => {
    const doc = note("- Alpha line\n- Bravo line\n\nZed")
    const other = person(doc)
    const was = read(doc)
    move(other.doc, idOf(blockWith(other.doc, "Bravo line")), blockWith(other.doc, "Alpha line"))
    other.send()
    expect(saveNote(doc, was, was.markdown.replace("- Alpha line\n", ""), options).broughtBack).toEqual([])
    expect(read(doc).markdown).toBe("- Bravo line\n\nZed")
  })

  it("keeps the line the agent removed that somebody has written in, and says so", () => {
    const doc = note("- Alpha line\n- Bravo line\n\nZed")
    const was = read(doc)
    const alpha = blockWith(doc, "Alpha line")
    textIn(alpha).insert(5, " and more")
    expect(saveNote(doc, was, "- Bravo line\n\nZed", options).broughtBack).toEqual([{ was: idOf(alpha), now: idOf(alpha) }])
  })

  it("keeps a bare address of an attached file as words", () => {
    const doc = note("Intro\n\nZed")
    add(doc, pageCard(doc), "affine:attachment", { "prop:sourceId": "https://files.example/r.pdf", "prop:name": "r.pdf" })
    const was = read(doc)
    saveNote(doc, was, was.markdown.replace("Intro", "Intro\n\nhttps://files.example/r.pdf"), options)
    expect([...stored(doc).values()].filter((block) => block.get("sys:flavour") === "affine:attachment")).toHaveLength(1)
  })

  it.each([
    ["something follows", "- Alpha line\n- Bravo line with many words in it\n\nZed"],
    ["nothing follows", "- Alpha line\n- Bravo line with many words in it"],
  ])("puts a new sub-item after the paragraph its parent has become, when %s", (_name, markdown) => {
    const doc = note(markdown)
    const other = person(doc)
    const was = read(doc)
    const old = blockWith(other.doc, "Bravo line with many words in it")
    const list = kids(pageCard(other.doc))
    const at = list.toArray().indexOf(idOf(old))
    const made = addBlock(other.doc, "affine:paragraph", { "prop:type": "text" })
    made.set("prop:text", textIn(old).clone())
    list.insert(at, [idOf(made)])
    list.delete(at + 1, 1)
    stored(other.doc).delete(idOf(old))
    other.send()
    saveNote(doc, was, was.markdown.replace("many words in it", "many words in it\n  - New sub item"), options)
    const now = read(doc).markdown
    expect(now.indexOf("New sub item")).toBeGreaterThan(now.indexOf("many words in it"))
  })

  it.each(["\u2028", "\u2029", "\r"])("saves a note whose card holds %j", (separator) => {
    const doc = note("x\n\nZed\n\n```canvas\ncard a: Alpha\n```")
    textIn(blockWith(doc, "Alpha")).insert(5, `${separator}second`)
    const was = read(doc)
    saveNote(doc, was, was.markdown.replace("Zed", "Zed reworded"), options)
    expect(read(doc).markdown).toContain("Zed reworded")
  })

  it.each(["a\nb", "a\\nb", "  lead", "tail  ", "a: b", "-> x", "`q`", "```", "\n", " ", "a\r\nb", "x\u2028y", "é -> b: c"])(
    "leaves an arrow labelled %j alone while another changes",
    (label) => {
      const doc = note("x\n\nZed\n\n```canvas\ncard a: A\ncard b: B\narrow page -> a: L1\narrow page -> b: L2\n```")
      const surface = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:surface")!
      const elements = (surface.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>
      const first = [...elements.values()].find((element) => String(element.get("text")) === "L1")!.get("text") as Y.Text
      first.delete(0, first.length)
      first.insert(0, label)
      const was = read(doc)
      saveNote(doc, was, was.markdown.replace(": L2", ": L2 new").replace("\nZed\n", "\nZed2\n"), options)
      expect(String(first)).toBe(label)
      expect(elements.size).toBe(2)
    },
  )

  it("adds cards and arrows to a note that has some", () => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "t", markdown: "x\n\n```canvas\ncard a: A\ncard b: B\narrow page -> a: one\narrow a -> b: two\n```" }, options)
    const name = Object.keys(read(doc).cards)[0]
    writeNote(doc, { title: "t", markdown: `more\n\n\`\`\`canvas\ncard c: C\narrow c -> ${name}: three\narrow page -> c\n\`\`\`` }, options)
    const now = read(doc).markdown
    for (const words of ["x", "more", ": one", ": two", ": three"]) expect(now).toContain(words)
  })

  it.each([
    ["adds an item", (markdown: string) => markdown.replace("- Bravo", "- Bravo\n- Charlie")],
    ["rewords a paragraph", (markdown: string) => markdown.replace("Zed", "Zed reworded")],
    ["removes both items", (markdown: string) => markdown.replace("- Alpha\n- Bravo\n\n", "")],
  ])("refuses at once when two people have indented two items under each other and the agent %s", (_name, change) => {
    const doc = note("- Alpha\n- Bravo\n\nZed")
    const [p, q] = [person(doc), person(doc)]
    const was = read(doc)
    move(p.doc, idOf(blockWith(p.doc, "Bravo")), blockWith(p.doc, "Alpha"))
    move(q.doc, idOf(blockWith(q.doc, "Alpha")), blockWith(q.doc, "Bravo"))
    p.send()
    q.send()
    const before = Y.encodeStateAsUpdate(doc)
    expect(() => within(1_000_000, () => saveNote(doc, was, change(was.markdown), options))).toThrow(BrokenNoteError)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it("saves whole after somebody has un-indented a sub-item, leaving nothing out of the tree", () => {
    const doc = note("- Parent item\n  - Sub item here\n\nKeep this paragraph")
    const was = read(doc)
    const other = person(doc)
    move(other.doc, idOf(blockWith(other.doc, "Sub item here")), pageCard(other.doc), 1)
    other.send()
    saveNote(doc, was, "- Parent item EDITED\n  - Sub item here\n  - Brand new words\n\nKeep this paragraph AGENT", options)
    for (const words of ["EDITED", "Sub item here", "Brand new words", "AGENT"]) expect(read(doc).markdown).toContain(words)
    expect(orphans(doc)).toEqual([])
  })

  it.each(["un-indents a child", "deletes a parent and keeps its child"])("saves after the editor's own store %s", async (act) => {
    const suite = await loadBlockSuite()
    const store = suite.createStore()
    const root = store.addBlock("affine:page", {})
    const holder = store.addBlock("affine:note", {}, root)
    const item = (words: string, under: string, flavour = "affine:list") => store.addBlock(flavour, { text: suite.text(words) }, under)
    item("Alpha item", holder)
    const bravo = item("Bravo item", holder)
    const child = item("Child of bravo", bravo)
    item("Zed last paragraph", holder, "affine:paragraph")
    const model = (id: string) => store.getBlock(id)!.model
    const was = read(store.spaceDoc)
    if (act.startsWith("un-indents")) store.moveBlocks([model(child)], model(holder), model(bravo), false)
    else store.deleteBlock(model(bravo), { bringChildrenTo: model(holder) })
    saveNote(store.spaceDoc, was, was.markdown.replace("Zed last paragraph", "Zed reworded paragraph"), options)
    expect(read(store.spaceDoc).markdown).toContain("Zed reworded paragraph")
    expect(read(store.spaceDoc).markdown).toContain("Child of bravo")
    expect(orphans(store.spaceDoc)).toEqual([])
    store.close()
  })
})
