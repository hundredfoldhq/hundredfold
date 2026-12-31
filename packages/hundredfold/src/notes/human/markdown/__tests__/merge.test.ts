/** What a save changes in a note that has moved on since the agent read it, and what it leaves alone. */
import { createHash } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { type BlockSuite, loadBlockSuite, type Store } from "../../__tests__/blocksuite.js"
import { appendToNote, CanvasLineError, readNote, saveNote, writeNote, type WriteOptions } from "../index.js"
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

describe("words found again after their block was split or changed kind", () => {
  /** As the editor splits a paragraph: the tail goes to a new block under it. */
  function split(server: Y.Doc, content: string, at: number): void {
    const { store, send } = editor(server)
    const whole = model(store, idOf(blockWith(server, content)))
    const above = store.getParent(whole)!
    store.addBlock("affine:paragraph", { text: whole.text!.split(at) }, above, above.children.indexOf(whole) + 1)
    send()
  }

  /** As the editor turns a paragraph into a task: a new block with a copy of its words, and the old one goes. */
  function turn(server: Y.Doc, content: string): void {
    const { store, send } = editor(server)
    const old = model(store, idOf(blockWith(server, content)))
    const above = store.getParent(old)!
    store.addBlock("affine:list", { type: "todo", text: old.text!.clone() }, above, above.children.indexOf(old))
    store.deleteBlock(old)
    send()
  }

  function write(server: Y.Doc, content: string): Stored {
    const { store, send } = editor(server)
    const above = model(store, idOf([...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:note")!))
    const id = store.addBlock("affine:paragraph", { text: library.text(content) }, above)
    send()
    return stored(server).get(id)!
  }

  const sentence = "first half and then the second half of it"

  it("follows a long tail split into a new block", () => {
    const server = note(sentence)
    const was = read(server)
    split(server, sentence, 15)
    const saved = saveNote(server, was, sentence.replace("second", "other"), options)
    expect(read(server).markdown).toBe("first half and \n\nthen the other half of it")
    expect(saved.broughtBack).toEqual([])
  })

  it("rewords a paragraph that has become a task", () => {
    const server = note("buy the white paint")
    const was = read(server)
    turn(server, "buy the white paint")
    expect(saveNote(server, was, "buy the green paint", options).broughtBack).toEqual([])
    expect(read(server).markdown).toBe("- [ ] buy the green paint")
  })

  it("puts short words back rather than look for them", () => {
    const server = note("buy paint")
    const was = read(server)
    const id = idOf(blockWith(server, "buy paint"))
    turn(server, "buy paint")
    const saved = saveNote(server, was, "buy green paint", options)
    expect(read(server).markdown).toBe("- [ ] buy paint\n\nbuy green paint")
    expect(saved.broughtBack).toEqual([{ was: id, now: idOf(blockWith(server, "buy green paint")) }])
  })

  it.each([
    ["somebody has written the same again", "please call the supplier today", "please call the supplier today"],
    ["they stand inside an older block too", "please call the supplier today", "and please call the supplier today, twice"],
  ])("changes nobody's words where %s", (_case, content, other) => {
    const server = note(content)
    const was = read(server)
    turn(server, content)
    const theirs = write(server, other)
    saveNote(server, was, "please call the bank today", options)
    expect(String(textIn(theirs))).toBe(other)
    expect(read(server).markdown).toContain("- [ ] please call the supplier today")
    expect(read(server).markdown).toContain("please call the bank today")
  })

  it("does not take a line written elsewhere for one that was turned and then typed in", () => {
    const server = note("please call the supplier today\n\nlater")
    const was = read(server)
    turn(server, "please call the supplier today")
    textIn(blockWith(server, "please call the supplier today")).insert(7, "Ann to ")
    const theirs = write(server, "please call the supplier today")
    saveNote(server, was, "please call the bank today\n\nlater", options)
    expect(String(textIn(theirs))).toBe("please call the supplier today")
    expect(read(server).markdown).toContain("please Ann to call the supplier today")
  })

  it("does not take the same line written again beside one that was removed for a turn", () => {
    const server = note("first\n\nplease call the supplier today")
    const was = read(server)
    const theirs = write(server, "please call the supplier today")
    const { store, send } = editor(server)
    const original = [...stored(server).values()].find((block) => block !== theirs && String(block.get("prop:text")) === "please call the supplier today")!
    store.deleteBlock(model(store, idOf(original)))
    send()
    const saved = saveNote(server, was, "first\n\nplease call the bank today", options)
    expect(String(textIn(theirs))).toBe("please call the supplier today")
    expect(saved.broughtBack).toHaveLength(1)
  })

  it("does not take a line written further down for a tail that was split off", () => {
    const server = note(`${sentence}\n\nlater`)
    const was = read(server)
    const { store, send } = editor(server)
    model(store, idOf(blockWith(server, sentence))).text!.delete(15, sentence.length - 15)
    send()
    const theirs = write(server, sentence.slice(15))
    saveNote(server, was, `${sentence.replace("second", "other")}\n\nlater`, options)
    expect(String(textIn(theirs))).toBe(sentence.slice(15))
  })

  it("does not guess which of two the same were read", () => {
    const server = note("please call the supplier today\n\nplease call the supplier today")
    const was = read(server)
    const [first, second] = [...stored(server).values()].filter((block) => String(block.get("prop:text")) === "please call the supplier today")
    const { store, send } = editor(server)
    store.deleteBlock(model(store, idOf(first)))
    store.deleteBlock(model(store, idOf(second)))
    send()
    const theirs = write(server, "please call the supplier today")
    saveNote(server, was, "please call the bank today\n\nplease call the supplier today", options)
    expect(String(textIn(theirs))).toBe("please call the supplier today")
  })

  it("does not look in a block that was there when the note was read", () => {
    const server = note("please call the supplier today\n\nx")
    const was = read(server)
    const older = blockWith(server, "x")
    const { store, send } = editor(server)
    store.deleteBlock(model(store, idOf(blockWith(server, "please call the supplier today"))))
    model(store, idOf(older)).text!.delete(0, 1)
    model(store, idOf(older)).text!.insert("please call the supplier today", 0)
    send()
    saveNote(server, was, "please call the bank today\n\nx", options)
    expect(String(textIn(older))).toBe("please call the supplier today")
  })
})

describe("what somebody took out that the agent wrote in", () => {
  const surface = (doc: Y.Doc): Y.Map<Y.Map<unknown>> => {
    const block = [...stored(doc).values()].find((one) => one.get("sys:flavour") === "affine:surface")!
    return (block.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>
  }
  const table = "| Room | Work |\n| --- | --- |\n| Kitchen | Paint |\n| Hall | Shelves |"
  const only = (doc: Y.Doc): Stored => [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:table")!

  /** Takes out a row or column as the editor does: its keys and its cells. */
  function drop(server: Y.Doc, content: string, part: "rows" | "columns"): string {
    const block = only(server)
    const cell = [...block.entries()].find(([, value]) => value instanceof Y.Text && String(value) === content)![0]
    const [row, column] = cell.slice("prop:cells.".length, -".text".length).split(":")
    const id = part === "rows" ? row : column
    server.transact(() => {
      for (const key of [...block.keys()]) {
        const gone = key.startsWith(`prop:${part}.${id}.`) || (part === "rows" ? key.startsWith(`prop:cells.${id}:`) : key.includes(`:${id}.`))
        if (gone) block.delete(key)
      }
    })
    return id
  }

  it.each([
    ["rows", "Shelves", "| Room | Work |\n| --- | --- |\n| Kitchen | Paint |\n| Hall | Shelves and hooks |"],
    ["columns", "Work", "| Room | Work |\n| --- | --- |\n| Kitchen | Paint |\n| Hall | Shelves and hooks |"],
  ] as const)("puts back %s of a table, whole, and says so", (part, content, expected) => {
    const server = note(table)
    const was = read(server)
    const id = drop(server, content, part)
    const saved = saveNote(server, was, was.markdown.replace("Shelves", "Shelves and hooks"), options)
    expect(read(server).markdown).toBe(expected)
    expect(saved.broughtBack).toEqual([{ was: `${idOf(only(server))}#${id}`, now: idOf(only(server)) }])
  })

  it("leaves a row gone that the agent did not write in", () => {
    const server = note(table)
    const was = read(server)
    drop(server, "Shelves", "rows")
    expect(saveNote(server, was, was.markdown.replace("Paint", "Paint it"), options).broughtBack).toEqual([])
    expect(read(server).markdown).toBe("| Room | Work |\n| --- | --- |\n| Kitchen | Paint it |")
  })

  it("puts back a block, and not one the agent only emptied", () => {
    const server = note("one\n\nthe second of them\n\n![cat](https://p.example/c.png)")
    const was = read(server)
    const id = idOf(blockWith(server, "the second of them"))
    const { store, send } = editor(server)
    store.deleteBlock(model(store, id))
    send()
    const saved = saveNote(server, was, was.markdown.replace("the second", "the other"), options)
    expect(saved.broughtBack).toEqual([{ was: id, now: idOf(blockWith(server, "the other of them")) }])
  })

  it("puts back a card", () => {
    const server = note("Page\n\n```canvas\ncard a: Price\n```")
    const was = read(server)
    const name = /card ([\w-]+):/.exec(was.markdown)![1]
    const { store, send } = editor(server)
    store.deleteBlock(model(store, name))
    send()
    const saved = saveNote(server, was, was.markdown.replace("Price", "Price of it"), options)
    expect(read(server).markdown).toContain(": Price of it")
    expect(saved.broughtBack.map((one) => one.was)).toEqual([name])
    expect(stored(server).get(saved.broughtBack[0].now)!.get("prop:displayMode")).toBe("edgeless")
  })

  it("keeps the words of a canvas text that has gone, as a card", () => {
    const server = note("Page\n\n```canvas\ncard a: Price\n```")
    server.transact(() => surface(server).set("t1", new Y.Map<unknown>([["type", "text"], ["id", "t1"], ["xywh", "[0,0,10,10]"], ["text", new Y.Text("loose words")]])))
    const was = read(server)
    surface(server).delete("t1")
    const saved = saveNote(server, was, was.markdown.replace("loose words", "looser words"), options)
    expect(read(server).markdown).toContain(": looser words")
    expect(saved.broughtBack.map((one) => one.was)).toEqual(["t1"])
  })

  const arrowed = "Page\n\n```canvas\ncard a: Price\narrow page -> a: if yes\n```"

  it("draws a relabelled arrow again", () => {
    const server = note(arrowed)
    const was = read(server)
    const id = was.arrows[0].id
    surface(server).delete(id)
    const saved = saveNote(server, was, was.markdown.replace("if yes", "if they agree"), options)
    expect(read(server).markdown).toContain(": if they agree")
    expect(saved.broughtBack.map((one) => one.was)).toEqual([id])
  })

  it("keeps a label as a card where the arrow has nothing left to join", () => {
    const server = note(arrowed)
    const was = read(server)
    const name = /card ([\w-]+):/.exec(was.markdown)![1]
    const id = was.arrows[0].id
    const { store, send } = editor(server)
    store.deleteBlock(model(store, name))
    send()
    surface(server).delete(id)
    saveNote(server, was, was.markdown.replace("if yes", "if they agree"), options)
    expect(surface(server).size).toBe(0)
    expect(read(server).markdown).toContain(": if they agree")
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

  it.each([
    ["one of several the same", "- Done\n- Done\n- Done\n\nlone filo", "- Done\n- Ask again\n- Done\n\nlone a1 filo", [0, 2]],
    ["a line rewritten from end to end, with another like it gone", "one\n\ntwo\n\nsix", "one\n\nred", [0]],
    ["the bullet in the quote, not the task that says more of it", "> words\n>\n> - kofi the\n\n- [ ] the", "> words\n>\n> - a1 the", [0]],
    ["the numbered item, not a bullet that says as much", "- tesu it's\n\n1. a-b it's", "1. a0 it's", []],
    ["the line with a word changed, not one with the same words turned round", "- daba koko peru\n- and\n- peru daba", "- daba a0 peru\n- and", [1]],
  ])("changes %s where it stands", (_case, markdown, sent, untouched) => {
    const server = note(markdown)
    const lines = () => [...stored(server).values()].filter((block) => block.get("prop:text") instanceof Y.Text)
    const before = lines().map((block) => [idOf(block), String(block.get("prop:text"))])
    edit(server, () => sent)
    const after = lines().map((block) => [idOf(block), String(block.get("prop:text"))])
    for (const i of untouched) expect(after).toContainEqual(before[i])
    // What was rewritten is the block that stood there, so words on their way still reach it.
    const rewritten = after.find(([, words]) => !before.some(([, was]) => was === words))!
    const stood = { "Ask again": 1, red: 1, "a1 the": 1, "a0 it's": 1, "daba a0 peru": 0 }[rewritten[1]]!
    expect(rewritten[0]).toBe(before[stood][0])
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

describe("what a review found", () => {
  const reachable = (doc: Y.Doc): boolean => {
    const listed = new Set([...stored(doc).values()].flatMap((block) => (block.get("sys:children") as Y.Array<string>).toArray()))
    return [...stored(doc)].every(([id, block]) => block.get("sys:flavour") === "affine:page" || listed.has(id))
  }
  const card = (doc: Y.Doc): Stored => [...stored(doc).values()].find((block) => block.get("prop:displayMode") === "edgeless")!

  /** As Tab, Shift-Tab and dragging do: the same block, listed somewhere else. */
  function move(server: Y.Doc, content: string, under: (store: Store) => ReturnType<typeof model>): void {
    const { store, send } = editor(server)
    store.moveBlocks([model(store, idOf(blockWith(server, content)))], under(store))
    send()
  }
  const note_ = (server: Y.Doc) => (store: Store) =>
    model(store, idOf([...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:note")!))

  it("saves whole after somebody has moved the block it would go beside", () => {
    const server = note("- P\n  - S")
    const was = read(server)
    move(server, "S", note_(server))
    saveNote(server, was, "- P\n  - S\n  - new words", options)
    expect(read(server).markdown).toBe("- P\n  - new words\n- S")
    expect(reachable(server)).toBe(true)
  })

  it.each([
    ["in a sentence", "a 😀 b", "a **😀** b"],
    ["with the words round it", "Ship it 🚀 today", "*Ship it 🚀 today*"],
    ["in a cell", "| a |\n| --- |\n| go 🚀 now |", "| a |\n| --- |\n| **go 🚀 now** |"],
    ["in a card", "x\n\n```canvas\ncard a: go 🚀 now\n```", "go **🚀** now"],
    ["outside the first plane", "see 𠜎 here", "see [𠜎 here](https://a.example)"],
  ])("formats a character of two units whole, %s", (_case, markdown, change) => {
    const server = note(markdown)
    const was = read(server)
    const sent = markdown.includes("canvas") ? was.markdown.replace("go 🚀 now", change) : change
    saveNote(server, was, sent, options)
    expect(read(server).markdown).toBe(sent)
  })

  it("keeps a card that somebody has moved a paragraph into", () => {
    const server = note("keep me please\n\nother\n\n```canvas\ncard a: Card text\n```")
    const was = read(server)
    move(server, "keep me please", (store) => model(store, idOf(card(server))))
    saveNote(server, was, "keep me please\n\nother\n\n```canvas\n```", options)
    expect(read(server).markdown).toContain("keep me please")
  })

  it("keeps a card holding a picture somebody has captioned", () => {
    const server = note("x\n\n```canvas\ncard a: ![](https://p.example/c.png)\n```")
    const was = read(server)
    ;[...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:image")!.set("prop:caption", "revenue")
    saveNote(server, was, "x\n\n```canvas\n```", options)
    expect(read(server).markdown).toContain("![revenue]")
  })

  it.each([
    ["a row wider than its header", "| Command | Meaning |\n| --- | --- |\n| ps aux | grep node | find the process |", ["ps aux", "grep node", "find the process"]],
    ["a pipe in code in a cell", "| Command | Meaning |\n| --- | --- |\n| `ps | grep` | find it |", ["ps", "grep", "find it"]],
    ["a reference to an address a link may not have", "Read the [spec][s].\n\n[s]: ../docs/spec.md", ["../docs/spec.md"]],
    ["a definition inside an item", "- See [d][d]\n\n  [d]: https://a.example/x", ["https://a.example/x"]],
    ["a definition inside a quote", "> See [d][d]\n>\n> [d]: https://a.example/x", ["https://a.example/x"]],
    ["two definitions of one name", "[a][1]\n\n[1]: https://first.example/a\n[1]: https://second.example/b", ["[a](https://first.example/a)", "https://second.example/b"]],
    ["a link with no words", "see [](http://a.example/x) end", ["http://a.example/x"]],
  ])("keeps every word of %s", (_case, markdown, kept) => {
    const server = note("Intro")
    saveNote(server, read(server), `Intro\n\n${markdown}`, options)
    const now = read(server).markdown
    for (const words of kept) expect(now).toContain(words)
  })

  it.each(["[www.example.com|Home]", "|www.x.example^", "Mirror|http://a.example|b", "see:http://localhost:XXXX"])(
    "reads a note that says %s",
    (words) => {
      const server = note("placeholder")
      const text = textIn(blockWith(server, "placeholder"))
      text.delete(0, text.length)
      text.insert(0, words)
      expect(() => saveNote(server, read(server), `${read(server).markdown}\n\nmore`, options)).not.toThrow()
      expect(String(text)).toBe(words)
    },
  )

  it.each([":\n\t>", "<\n\t>](", "|---|\n\t|---|", "a\n  - b"])("reads an item holding %j as one item", (words) => {
    const server = note("- PH")
    const text = textIn(blockWith(server, "PH"))
    text.delete(0, 2)
    text.insert(0, words)
    const blocks = stored(server).size
    saveNote(server, read(server), `${read(server).markdown}\n\nmore`, options)
    expect(String(text)).toBe(words)
    expect(stored(server).size).toBe(blocks + 1)
  })

  it.each(["$$a|b$$", "$x|y$", "[^1]|[x]", "<i|>"])("reads %s typed in a cell as it is", (words) => {
    const server = note("| PH | x |\n| --- | --- |")
    const cell = [...[...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:table")!.values()]
    const text = cell.find((value) => String(value) === "PH") as Y.Text
    text.delete(0, 2)
    text.insert(0, words)
    saveNote(server, read(server), `${read(server).markdown}\n\nmore`, options)
    expect(String(text)).toBe(words)
    const again = note(read(server).markdown)
    expect(read(again).markdown).toBe(read(server).markdown)
  })

  it("reads an address before a pipe in a cell as it is", () => {
    const server = note("| a |\n| --- |\n| http://x.example\\| |")
    const cell = [...[...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:table")!.values()]
    expect(cell.filter((value) => value instanceof Y.Text).map(String)).toContain("http://x.example|")
  })

  it.each([
    ["turns it into a task", (store: Store, id: string) => {
      const old = model(store, id)
      const above = store.getParent(old)!
      const made = store.addBlock("affine:list", { type: "todo", text: old.text!.clone() }, above, above.children.indexOf(old))
      store.moveBlocks([...old.children], model(store, made))
      store.deleteBlock(old)
    }],
    ["deletes it and keeps what is under it", (store: Store, id: string) => {
      const old = model(store, id)
      store.deleteBlock(old, { bringChildrenTo: store.getParent(old)! })
    }],
  ])("leaves blocks where they are when somebody %s", (_case, act) => {
    const server = note("- Alpha\n- Bravo\n  - Child\n- Delta\n\nZed")
    const was = read(server)
    const { store, send } = editor(server)
    act(store, idOf(blockWith(server, "Bravo")))
    send()
    const before = read(server).markdown
    saveNote(server, was, was.markdown.replace("Zed", "Zed again"), options)
    expect(read(server).markdown).toBe(before.replace("Zed", "Zed again"))
  })

  it("keeps an arrow's label somebody has written since, beside the agent's", () => {
    const server = note("x\n\n```canvas\ncard a: A\narrow page -> a\n```")
    const was = read(server)
    const surface = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:surface")!
    const arrow = [...((surface.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>).values()][0]
    arrow.set("text", new Y.Text("blocked by"))
    saveNote(server, was, was.markdown.replace(/(arrow page -> \S+)/, "$1: depends on"), options)
    expect(read(server).markdown).toContain(": blocked by depends on")
  })

  it("leaves a label with a space at its end alone", () => {
    const server = note("x\n\n```canvas\ncard a: A\narrow page -> a: yes\n```")
    const surface = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:surface")!
    const arrow = [...((surface.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>).values()][0]
    ;(arrow.get("text") as Y.Text).insert(3, " ")
    const was = read(server)
    saveNote(server, was, was.markdown.replace("x", "y"), options)
    expect(String(arrow.get("text"))).toBe("yes ")
  })

  it("renames and moves an attached file as the block it is", () => {
    const server = note("Zed")
    const file = new Y.Map<unknown>([["sys:id", "file1"], ["sys:flavour", "affine:attachment"], ["sys:version", 1], ["sys:children", new Y.Array()], ["prop:name", "report.pdf"], ["prop:sourceId", "src1"]])
    server.transact(() => {
      stored(server).set("file1", file)
      const holder = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:note")!
      ;(holder.get("sys:children") as Y.Array<string>).insert(0, ["file1"])
    })
    const was = read(server)
    expect(saveNote(server, was, was.markdown.replace("report.pdf", "final.pdf"), options).broughtBack).toEqual([])
    expect(file.get("prop:name")).toBe("final.pdf")
    edit(server, () => "Zed\n\n![final.pdf](/api/human-notes/n1/files/src1#file)")
    expect(read(server).markdown).toBe("Zed\n\n![final.pdf](/api/human-notes/n1/files/src1#file)")
    expect([...stored(server).values()].filter((block) => block.get("sys:flavour") === "affine:attachment")).toHaveLength(1)
  })

  it.each([["above", true], ["below", false]])("keeps a link to a file and the file in place when they come to read alike, the link %s", (_, linkFirst) => {
    const full: WriteOptions = { fileAddress: (source) => `https://gateway.example/notes/n1/files/${source}` }
    const address = full.fileAddress("src1")
    const doc = new Y.Doc()
    writeNote(doc, { title: "Plan", markdown: "Zed\n\nlinked\n\nbetween" }, full)
    const holder = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")!
    const ids = holder.get("sys:children") as Y.Array<string>
    const paragraph = ids.get(1)
    const file = new Y.Map<unknown>([["sys:id", "file1"], ["sys:flavour", "affine:attachment"], ["sys:version", 1], ["sys:children", new Y.Array()], ["prop:name", "report.pdf"], ["prop:sourceId", "src1"]])
    doc.transact(() => {
      const text = stored(doc).get(paragraph)!.get("prop:text") as Y.Text
      text.delete(0, text.length)
      text.insert(0, "the report", { link: address })
      stored(doc).set("file1", file)
      ids.insert(linkFirst ? ids.length : 1, ["file1"])
    })
    const order = ids.toArray()
    const was = readNote(doc, full)
    saveNote(doc, was, was.markdown.replace("[the report]", "[report.pdf]"), full)
    expect(ids.toArray()).toEqual(order)
    expect(String(stored(doc).get(paragraph)!.get("prop:text"))).toBe("report.pdf")
    expect(file.get("prop:name")).toBe("report.pdf")
  })

  it("keeps what somebody added under an item above it when it is turned into code", () => {
    const server = note("- some list item words\n\nZed")
    const was = read(server)
    const { store, send } = editor(server)
    store.addBlock("affine:list", { text: library.text("typed sub item") }, model(store, idOf(blockWith(server, "some list item words"))))
    send()
    saveNote(server, was, was.markdown.replace("- some list item words", "```\nsome list item words\n```"), options)
    expect(read(server).markdown).toBe("```\nsome list item words\n```\n\n- typed sub item\n\nZed")
  })

  it("makes nothing of a new note with a canvas line that names nothing", () => {
    const doc = new Y.Doc()
    expect(() => writeNote(doc, { title: "t", markdown: "x\n\n```canvas\narrow page -> nowhere\n```" }, options)).toThrow(CanvasLineError)
    expect(stored(doc).size).toBe(0)
  })

  it.each([
    ["an empty item", "- above\n  - PH", ""],
    ["a number other than 1", "- above\n\n  5. PH", "five"],
  ])("keeps %s under an item's words apart from them", (_case, markdown, words) => {
    const server = note(markdown)
    const text = textIn(blockWith(server, "PH"))
    text.delete(0, 2)
    text.insert(0, words)
    const was = read(server)
    const blocks = stored(server).size
    saveNote(server, was, was.markdown.replace("above", "above all"), options)
    expect(stored(server).size).toBe(blocks)
    expect(read(server).markdown).toBe(was.markdown.replace("above", "above all"))
    expect(String(textIn(blockWith(server, "above all")))).toBe("above all")
  })

  it.each([
    ["a box typed in an item", "- PH", "[x] not a task"],
    ["a picture typed as words", "PH", "![a](https://x.example/p.png)"],
  ])("reads %s back as words", (_case, markdown, words) => {
    const server = note(markdown)
    const block = blockWith(server, "PH")
    const text = textIn(block)
    text.delete(0, 2)
    text.insert(0, words)
    const was = read(server)
    // Written so that it reads as neither.
    expect(was.markdown).not.toMatch(/^(- \[x\]|!\[)/m)
    saveNote(server, was, `${was.markdown}\n\nmore`, options)
    expect(String(text)).toBe(words)
    expect([...stored(server).values()].map((one) => one.get("sys:flavour"))).not.toContain("affine:image")
    saveNote(server, read(server), "more", options)
    expect(stored(server).get(idOf(block))).toBeUndefined()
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

describe("the keys that order a table", () => {
  const orders = (doc: Y.Doc): string[] =>
    [...[...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:table")!.entries()]
      .filter(([key]) => key.startsWith("prop:rows.") && key.endsWith(".order"))
      .map(([, value]) => String(value))

  it("are made as the editor makes them, however often a row is put between two", () => {
    const server = note("| a |\n| --- |\n| first row |\n| last row |")
    for (let i = 0; i < 40; i++) edit(server, (md) => md.replace("| first row |", `| first row |\n| row number ${i} |`))
    for (const order of orders(server)) expect(order).toMatch(/^[a-zA-Z][0-9A-Za-z]{1,24}0[1-9A-Za-z]{32}$/)
    expect(read(server).markdown).toContain("| row number 39 |\n| row number 38 |")
  })

  it("never stop a save, whatever is stored", () => {
    const server = note("| a |\n| --- |\n| one |")
    const table = [...stored(server).values()].find((block) => block.get("sys:flavour") === "affine:table")!
    for (const key of [...table.keys()]) if (key.startsWith("prop:rows.") && key.endsWith(".order")) table.set(key, `z${key.length}`)
    expect(() => edit(server, (md) => `${md}\n| two |`)).not.toThrow()
    expect(read(server).markdown).toContain("| two |")
  })
})

describe("lines never shown", () => {
  it.each([" ", "\t"])("go with the item the agent removes, though they hold %j", (spaces) => {
    const server = note("- Parent line\n\nZed")
    const { store, send } = editor(server)
    const id = store.addBlock("affine:paragraph", { text: library.text(spaces) }, model(store, idOf(blockWith(server, "Parent line"))))
    send()
    expect(edit(server, () => "Zed")).toBe("Zed")
    expect(stored(server).has(id)).toBe(false)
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
    const old = idOf(card)
    server.transact(() => {
      stored(server).set(odd, copy)
      stored(server).delete(old)
      const children = root.get("sys:children") as Y.Array<string>
      children.delete(children.toArray().indexOf(old))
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
