/** What a save changes in a note that has moved on since the agent read it, and what it leaves alone. */
import { createHash } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { type BlockSuite, loadBlockSuite, type Store } from "../../__tests__/blocksuite.js"
import { appendToNote, CanvasLineError, saveNote } from "../index.js"
import { blockWith, edit, idOf, note, options, read, save, type Stored, stored, textIn } from "./fixtures.js"

let library: BlockSuite
const open: Store[] = []

beforeAll(async () => {
  library = await loadBlockSuite()
})

afterAll(() => {
  for (const store of open) store.close()
})

/** A person's copy in the editor's own store, sent to the gateway when asked. */
function editor(server: Y.Doc): { store: Store; send: () => void } {
  const store = library.createStore()
  open.push(store)
  Y.applyUpdate(store.spaceDoc, Y.encodeStateAsUpdate(server))
  return { store, send: () => Y.applyUpdate(server, Y.encodeStateAsUpdate(store.spaceDoc, Y.encodeStateVector(server))) }
}

const model = (store: Store, id: string) => store.getBlock(id)!.model

describe("words changed in place", () => {
  it("keeps what somebody typed in the sentence the agent reworded", () => {
    const server = note("The launch is on Friday.")
    const was = read(server)
    const block = blockWith(server, "The launch is on Friday.")
    const text = textIn(block)
    const { store, send } = editor(server)
    model(store, idOf(block)).text!.insert("big ", 4)
    send()
    save(server, was, "The launch moved to Monday.")
    expect(String(text)).toBe("The big launch moved to Monday.")
    // The same block, and the same text in it: somebody's cursor and undo are still on them.
    expect(textIn(stored(server).get(idOf(block))!)).toBe(text)
  })

  it("keeps words still on their way when the agent saves", () => {
    const server = note("alpha beta gamma")
    const was = read(server)
    const { store, send } = editor(server)
    const block = blockWith(server, "alpha beta gamma")
    model(store, idOf(block)).text!.insert(" delta", 16)
    save(server, was, "ALPHA beta gamma and more")
    send()
    expect(String(textIn(block))).toMatch(/^ALPHA beta gamma.*$/)
    expect(String(textIn(block))).toContain(" delta")
    expect(String(textIn(block))).toContain(" and more")
  })

  it("keeps a colour and an underline when the words they are on change", () => {
    const server = note("plain red words")
    const text = textIn(blockWith(server, "plain red words"))
    text.format(6, 3, { color: "red", underline: true })
    const was = read(server)
    save(server, was, "plain crimson words")
    expect(text.toDelta()).toContainEqual({ insert: "crimson", attributes: { color: "red", underline: true } })
    save(server, read(server), "plain **crimson** words")
    expect(text.toDelta()).toContainEqual({ insert: "crimson", attributes: { color: "red", underline: true, bold: true } })
  })

  it("never splits a character in two", () => {
    const server = note("go 👍 now")
    save(server, read(server), "go 👎 now")
    expect(String(textIn(blockWith(server, "go 👎 now")))).toBe("go 👎 now")
  })

  it("keeps spaces somebody left at the end of a line out of the way of an addition", () => {
    const server = note("Hello")
    const text = textIn(blockWith(server, "Hello"))
    text.insert(5, " ")
    save(server, read(server), "Hello world")
    expect(String(text)).toBe("Hello world ")
  })
})

describe("a block somebody has changed the shape of", () => {
  it("follows words split into a new block", () => {
    const server = note("first half and second half")
    const was = read(server)
    const block = blockWith(server, "first half and second half")
    const { store, send } = editor(server)
    // As the editor splits a paragraph: the tail goes to a new block.
    const whole = model(store, idOf(block))
    const tail = whole.text!.split(15)
    const above = store.getParent(whole)!
    store.addBlock("affine:paragraph", { text: tail }, above, above.children.indexOf(whole) + 1)
    send()
    save(server, was, "first half and second portion")
    expect(read(server).markdown).toBe("first half and \n\nsecond portion".replace("and ", "and&#32;").replace("&#32;", " "))
  })

  it("rewords a paragraph that has become a task", () => {
    const server = note("buy paint")
    const was = read(server)
    const block = blockWith(server, "buy paint")
    const { store, send } = editor(server)
    const old = model(store, idOf(block))
    const above = store.getParent(old)!
    store.addBlock("affine:list", { type: "todo", text: old.text!.clone() }, above, above.children.indexOf(old))
    store.deleteBlock(old)
    send()
    save(server, was, "buy white paint")
    expect(read(server).markdown).toBe("- [ ] buy white paint")
  })

  it("puts back a block the agent reworded that somebody has removed", () => {
    const server = note("one\n\ntwo\n\nthree")
    const was = read(server)
    const block = blockWith(server, "two")
    const { store, send } = editor(server)
    store.deleteBlock(model(store, idOf(block)))
    send()
    save(server, was, "one\n\ntwo, reworded\n\nthree")
    expect(read(server).markdown).toBe("one\n\ntwo, reworded\n\nthree")
  })

  it("leaves a block gone that the agent did not change", () => {
    const server = note("one\n\ntwo\n\nthree")
    const was = read(server)
    const { store, send } = editor(server)
    store.deleteBlock(model(store, idOf(blockWith(server, "two"))))
    send()
    save(server, was, "one!\n\ntwo\n\nthree")
    expect(read(server).markdown).toBe("one!\n\nthree")
  })
})

describe("blocks taken out, moved and turned", () => {
  it("takes out what the agent removed", () => {
    const server = note("keep\n\ndrop\n\n- also drop\n  - and its child\n\nkeep too")
    expect(edit(server, () => "keep\n\nkeep too")).toBe("keep\n\nkeep too")
  })

  it("keeps a block the agent removed that somebody has written in since", () => {
    const server = note("keep\n\ndrop me")
    const was = read(server)
    textIn(blockWith(server, "drop me")).insert(7, " not")
    save(server, was, "keep")
    expect(read(server).markdown).toBe("keep\n\ndrop me not")
  })

  it("keeps an item the agent removed that somebody has put something under", () => {
    const server = note("- parent")
    const was = read(server)
    const { store, send } = editor(server)
    const parent = model(store, idOf(blockWith(server, "parent")))
    store.addBlock("affine:list", { text: library.text("new child") }, parent)
    send()
    save(server, was, "")
    expect(read(server).markdown).toBe("- parent\n  - new child")
  })

  it("moves a block with its id, and words on their way still reach it", () => {
    const server = note("first\n\nsecond\n\nthird")
    const was = read(server)
    const block = blockWith(server, "third")
    const { store, send } = editor(server)
    model(store, idOf(block)).text!.insert(" typed", 5)
    save(server, was, "third\n\nfirst\n\nsecond")
    send()
    expect(read(server).markdown).toBe("third typed\n\nfirst\n\nsecond")
    expect(textIn(stored(server).get(idOf(block))!).toString()).toBe("third typed")
  })

  it("changes a heading's level and ticks a task without making a new block", () => {
    const server = note("## Plan\n\n- [ ] paint")
    const [heading, task] = [blockWith(server, "Plan"), blockWith(server, "paint")]
    expect(edit(server, () => "### Plan\n\n- [x] paint")).toBe("### Plan\n\n- [x] paint")
    expect(idOf(blockWith(server, "Plan"))).toBe(idOf(heading))
    expect(idOf(blockWith(server, "paint"))).toBe(idOf(task))
  })

  it("indents, outdents and swaps parent and child", () => {
    const server = note("- a\n- b\n- c")
    const ids = () => ["a", "b", "c"].map((word) => idOf(blockWith(server, word)))
    const before = ids()
    expect(edit(server, () => "- a\n  - b\n- c")).toBe("- a\n  - b\n- c")
    expect(edit(server, () => "- b\n  - a\n- c")).toBe("- b\n  - a\n- c")
    expect(edit(server, () => "- a\n- b\n- c")).toBe("- a\n- b\n- c")
    expect(ids()).toEqual(before)
  })

  it("turns a paragraph into a task with a copy of its words and formatting", () => {
    const server = note("do **this** now")
    expect(edit(server, () => "- [ ] do **this** now")).toBe("- [ ] do **this** now")
  })

  it("puts new blocks where they were written", () => {
    const server = note("a\n\nd")
    expect(edit(server, () => "zero\n\na\n\nb\n\n- c\n  - nested\n\nd\n\ne")).toBe("zero\n\na\n\nb\n\n- c\n  - nested\n\nd\n\ne")
  })

  it("writes into a note that has only an empty line", () => {
    const server = note("")
    expect(edit(server, () => "# Now\n\nwords")).toBe("# Now\n\nwords")
  })
})

describe("tables", () => {
  const table = "| Room | Work |\n| --- | --- |\n| Kitchen | Paint |\n| Hall | Shelves |"
  const only = (doc: Y.Doc): Stored => [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:table")!

  it("changes a cell in place and keeps a column's width", () => {
    const server = note(table)
    const block = only(server)
    const column = [...block.keys()].find((key) => key.endsWith(".columnId"))!.split(".")[1]
    block.set(`prop:columns.${column}.width`, 300)
    const cell = [...block.entries()].find(([, value]) => String(value) === "Paint")!
    expect(edit(server, (md) => md.replace("Paint", "Paint it"))).toContain("| Kitchen | Paint it |")
    expect(block.get(cell[0])).toBe(cell[1])
    expect(block.get(`prop:columns.${column}.width`)).toBe(300)
  })

  it("adds and removes rows and columns", () => {
    const server = note(table)
    const wider = "| Room | Who | Work |\n| --- | --- | --- |\n| Hall | Ben | Shelves |\n| Porch | Cam | Sweep |"
    expect(edit(server, () => wider)).toBe(wider)
    const narrower = "| Room |\n| --- |\n| Porch |"
    expect(edit(server, () => narrower)).toBe(narrower)
  })

  it("keeps a row somebody added, and one they wrote in that the agent removed", () => {
    const server = note(table)
    const was = read(server)
    const cell = [...only(server).entries()].find(([, value]) => String(value) === "Shelves")![1] as Y.Text
    cell.insert(7, " and hooks")
    save(server, was, "| Room | Work |\n| --- | --- |\n| Kitchen | Paint |")
    expect(read(server).markdown).toContain("| Hall | Shelves and hooks |")
  })
})

describe("the canvas", () => {
  const body = "Page words\n\n```canvas\ncard a: Ask customers\ncard b: Price\narrow page -> a\narrow a -> b: if yes\n```"
  const cardId = (doc: Y.Doc, content: string): string => {
    const line = new RegExp(`card ([\\w-]+): ${content}`).exec(read(doc).markdown)
    return line![1]
  }

  it("answers with lasting names, and places a new card clear of the others", () => {
    const server = note(body)
    const [a, b] = [cardId(server, "Ask customers"), cardId(server, "Price")]
    const markdown = edit(server, (md) => md.replace("\narrow", `\ncard c: Third\narrow`).replace(/```$/, `arrow ${b} -> c\n\`\`\``))
    expect(markdown).toContain(`arrow ${a} -> ${b}: if yes`)
    expect(markdown).toContain(`arrow ${b} -> ${cardId(server, "Third")}`)
    const spots = [...stored(server).values()].filter((block) => block.get("prop:displayMode") === "edgeless").map((block) => block.get("prop:xywh"))
    expect(new Set(spots).size).toBe(3)
  })

  it("rewords a card in place and keeps where it is", () => {
    const server = note(body)
    const id = cardId(server, "Price")
    stored(server).get(id)!.set("prop:xywh", "[900,900,300,100]")
    const words = blockWith(server, "Price")
    edit(server, (md) => md.replace(": Price", ": Price\\nKeep it for a year"))
    expect(stored(server).get(id)!.get("prop:xywh")).toBe("[900,900,300,100]")
    expect(stored(server).get(idOf(words))).toBeDefined()
    expect(read(server).markdown).toContain(`card ${id}: Price\\nKeep it for a year`)
  })

  it("takes out a removed card and arrow, and keeps a card somebody has written in", () => {
    const server = note(body)
    const without = (md: string) => md.split("\n").filter((line) => !line.includes("Price") && !line.includes("if yes")).join("\n")
    expect(edit(server, without)).not.toMatch(/Price|if yes/)
    const other = note(body)
    const was = read(other)
    textIn(blockWith(other, "Price")).insert(5, " list")
    save(other, was, without(was.markdown))
    expect(read(other).markdown).toContain("Price list")
  })

  it("leaves the canvas as it is when the text has no canvas block", () => {
    const server = note(body)
    const before = read(server).markdown
    expect(edit(server, () => "New page words")).toBe(before.replace("Page words", "New page words"))
  })

  it("rewords an arrow's label", () => {
    const server = note(body)
    expect(edit(server, (md) => md.replace("if yes", "if they agree"))).toContain("if they agree")
  })

  it.each([
    ["a line that is none of them", "nonsense here", /line \d+ of the note: not a card/],
    ["an arrow to nothing", "arrow page -> nowhere", /there is no card "nowhere"/],
    ["a text that is not there", "text t9: hello", /there is no text "t9"/],
    ["a name used twice", "card a: x\ncard a: y", /used twice/],
  ])("refuses the whole save for %s, and changes nothing", (_name, line, message) => {
    const server = note(body)
    const was = read(server)
    const before = Y.encodeStateAsUpdate(server)
    const sent = was.markdown.replace("Page words", "Changed").replace(/```$/, `${line}\n\`\`\``)
    expect(() => saveNote(server, was, sent, options)).toThrow(message)
    expect(() => saveNote(server, was, sent, options)).toThrow(CanvasLineError)
    expect(Y.encodeStateAsUpdate(server)).toEqual(before)
  })

  it("only adds when appending, and refuses a name that is taken", () => {
    const server = note(body)
    const a = cardId(server, "Ask customers")
    appendToNote(server, `More words\n\n\`\`\`canvas\ncard new: Fresh\narrow ${a} -> new\narrow page -> ${a}\n\`\`\``, options)
    const markdown = read(server).markdown
    expect(markdown).toContain("Page words\n\nMore words\n\n```canvas")
    expect(markdown.match(/^card /gm)).toHaveLength(3)
    expect(markdown.match(new RegExp(`^arrow page -> ${a}$`, "gm"))).toHaveLength(1)
    expect(() => appendToNote(server, `\`\`\`canvas\ncard ${a}: again\n\`\`\``, options)).toThrow(/already a card/)
  })

  it("keeps page code written like a canvas block as code", () => {
    const server = note("````\n```canvas\ncard z: not a card\n```\n````")
    expect(read(server).markdown).not.toContain("card z: not a card\n```\n\n```canvas")
    const fenced = note("```canvas\ncard z: x\n```\n\n```canvas\n```")
    const markdown = read(fenced).markdown
    expect(save(fenced, read(fenced), `${markdown}\n`).updates).toBe(0)
  })
})

describe("the record", () => {
  it("has a revision that stands for exactly the text", () => {
    const was = read(note("# Some words\n\n```canvas\ncard a: b\n```"))
    expect(was.revision).toBe(createHash("sha256").update(was.markdown).digest("hex"))
    expect(JSON.parse(JSON.stringify(was))).toEqual(was)
  })

  it("is one transaction for one save, with the origin it was given", () => {
    const server = note("a\n\nb")
    const origins: unknown[] = []
    server.on("afterTransaction", (transaction: Y.Transaction) => origins.push(transaction.origin))
    saveNote(server, read(server), "a2\n\n- c\n\n```canvas\ncard n: m\n```", { ...options, origin: "an agent" })
    expect(origins).toEqual(["an agent"])
  })
})

describe("a table put in another order", () => {
  it("moves the rows and columns, with what is in them", () => {
    const server = note("| Room | Work |\n| --- | --- |\n| Kitchen | Paint |\n| Hall | Shelves |\n| Porch | Sweep |")
    const sorted = "| Work | Room |\n| --- | --- |\n| Sweep | Porch |\n| Paint | Kitchen |\n| Shelves | Hall |"
    expect(edit(server, () => sorted)).toBe(sorted)
  })
})

describe("what a save must not take for its own", () => {
  it("leaves a word alone that is the same as one already taken out", () => {
    const server = note("bake the bread and bake the cakes today please")
    const was = read(server)
    const block = blockWith(server, "bake the bread and bake the cakes today please")
    const text = textIn(block)
    // Another writer takes the second "bake the cakes " out and writes something of their own.
    text.delete(19, 15)
    text.insert(19, "ice a flan ")
    save(server, was, "roast some potatoes")
    expect(String(text)).toContain("ice a flan")
    expect(String(text)).toContain("roast some potatoes")
  })

  it("keeps a caption two have changed, and a picture somebody has captioned since", () => {
    const server = note("![cat](https://p.example/c.png)")
    const picture = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:image")!
    const was = read(server)
    picture.set("prop:caption", "my cat")
    save(server, was, "![cat asleep](https://p.example/c.png)")
    expect(picture.get("prop:caption")).toBe("my cat asleep")
    const then = read(server)
    picture.set("prop:caption", "my old cat asleep")
    save(server, then, "")
    expect(read(server).markdown).toContain("my old cat asleep")
  })

  it("takes out a removed card that had an empty line under its words, and its arrow", () => {
    const server = note("Page\n\n```canvas\ncard a: Price\narrow page -> a\n```")
    const card = [...stored(server).values()].find((block) => block.get("prop:displayMode") === "edgeless")!
    const { store, send } = editor(server)
    store.addBlock("affine:paragraph", {}, model(store, idOf(card)))
    send()
    save(server, read(server), "Page\n\n```canvas\n```")
    expect(read(server).markdown).toBe("Page")
    expect(stored(server).get(idOf(card))).toBeUndefined()
  })

  it("can save a canvas whose card has an id the lines cannot hold", () => {
    const server = note("Page\n\n```canvas\ncard a: Price\n```")
    const card = [...stored(server).values()].find((block) => block.get("prop:displayMode") === "edgeless")!
    // As a page that is not ours might make one.
    const odd = 'x"] y'
    const copy = new Y.Map<unknown>([...card.entries()].map(([key, value]) => [key, value instanceof Y.AbstractType ? value.clone() : value]))
    copy.set("sys:id", odd)
    const root = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:page")!
    server.transact(() => {
      stored(server).set(odd, copy)
      stored(server).delete(idOf(card))
      const children = root.get("sys:children") as Y.Array<string>
      children.delete(children.toArray().indexOf(idOf(card)))
      children.push([odd])
    })
    const markdown = read(server).markdown
    expect(markdown).toMatch(/^card x[0-9a-f]{16}: Price$/m)
    save(server, read(server), markdown.replace("Price", "Price it"))
    expect(read(server).markdown).toMatch(/^card x[0-9a-f]{16}: Price it$/m)
  })
})

describe("a canvas block an agent has not written quite as given", () => {
  const body = "Page\n\n```canvas\ncard a: Price\narrow page -> a\n```"

  it("still reads it when a section was added after it", () => {
    const server = note(body)
    const markdown = edit(server, (md) => `${md}\n\n## More\n\nafter the block`)
    expect(markdown).toMatch(/^Page\n\n## More\n\nafter the block\n\n```canvas\n/)
    expect(markdown.match(/card /g)).toHaveLength(1)
  })

  it("allows spaces where they change nothing", () => {
    const server = note(body)
    const markdown = edit(server, (md) => md.replace(/arrow page -> (\S+)/, "  arrow page->$1 : if so").replace(": Price", " : Price"))
    expect(markdown).toMatch(/^arrow page -> \S+: if so$/m)
    expect(markdown.match(/^card /gm)).toHaveLength(1)
  })

  it("keeps a canvas block quoted inside other code as code", () => {
    const server = note("Page")
    const markdown = edit(server, (md) => `${md}\n\n\`\`\`\`md\n\`\`\`canvas\ncard z: example\n\`\`\`\n\`\`\`\`\n\ndone`)
    expect(markdown).toContain("card z: example")
    expect(markdown).toMatch(/done$/)
  })
})
