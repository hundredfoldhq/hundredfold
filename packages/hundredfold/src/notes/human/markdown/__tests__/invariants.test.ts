/**
 * What must hold after any save, whatever the merge does inside. An agent makes several edits to the text in one save
 * (removing, moving, joining, splitting, renaming, rewording, indenting, copying, moving a file to a card and back,
 * blank lines, another address for a picture from the internet, a file's mark dropped) while one or two people remove,
 * turn, move, add, caption, type, and empty a line and put it under another. Only the text and the stored blocks are
 * looked at. `NOTES_MARKDOWN_ROUNDS` and `NOTES_MARKDOWN_SEED` as in `rounds.test.ts`.
 *
 * - A file or picture of the note's own whose address is anywhere in what was sent is still there, or another block of
 *   its source is. The answer names one only when no block of its source stands, and one somebody has captioned or
 *   renamed does not go. A picture from the internet goes when its line goes.
 * - A block keeps its kind unless the agent rewrote its line.
 * - Blocks nobody moved keep their order. One the agent moved is where it was sent, or where it was.
 * - A new line is under the line it was written under, or the nearest over it that still stands. It comes after the
 *   nearest earlier line written beside it, or over it, that still stands, and nothing written after it is between the
 *   two unless somebody moved that.
 * - A block that is kept against the agent's removal keeps everything under it.
 *
 * Two things the contract's rows allow may put lines out of that order. A round with one of them is told apart by
 * the line concerned and counted. Every round is checked for words lost or doubled.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { findBreaks } from "../../repair.js"
import { addBlock, addNote, ensureRoot, ensureSurface } from "../build.js"
import { readNote, saveNote, type WriteOptions } from "../index.js"
import { person, stored, type Stored } from "./fixtures.js"
import { random } from "./random.js"

const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 600)
const SEED = Number(process.env.NOTES_MARKDOWN_SEED ?? 20_261_231)

type Random = ReturnType<typeof random>
const pick = <T>(dice: Random, list: readonly T[]): T => list[dice.below(list.length)]

const BASES = ["/api/human-notes/n1/files/", "https://gateway.example/notes/n1/files/"]

interface Round {
  dice: Random
  next: number
  doc: Y.Doc
  options: WriteOptions
}

const token = (round: Round): string => `w${round.next++}ß`
const words = (round: Round): string => Array.from({ length: 2 + round.dice.below(3) }, () => token(round)).join(" ")

const flavour = (block: Stored): string => block.get("sys:flavour") as string
const kids = (block: Stored): Y.Array<string> => block.get("sys:children") as Y.Array<string>
const isFile = (block: Stored): boolean => flavour(block) === "affine:attachment" || flavour(block) === "affine:image"
const isWeb = (address: string): boolean => /^https?:/.test(address)
/** What an address on the internet may have after it. */
const ENDINGS = ["?w=2", ".png", "/large", "#x"]
const parentOf = (doc: Y.Doc, id: string): string => [...stored(doc)].find(([, one]) => kids(one)?.toArray().includes(id))![0]
const noteShown = (doc: Y.Doc, edgeless: boolean): string =>
  [...stored(doc)].find(([, one]) => flavour(one) === "affine:note" && (one.get("prop:displayMode") === "edgeless") === edgeless)![0]
const pageCard = (doc: Y.Doc): string => noteShown(doc, false)

/** The ids under `id` in reading order. */
const under = (doc: Y.Doc, id: string): string[] =>
  (kids(stored(doc).get(id)!)?.toArray() ?? []).flatMap((child) => [child, ...under(doc, child)])

function make(round: Round, holder: string, depth: number): void {
  const { dice, doc } = round
  const what = pick(dice, depth ? ["list", "list", "paragraph", "file", "image", "web"] : ["paragraph", "paragraph", "list", "list", "file", "file", "image", "web", "link"])
  let made: Stored
  const files = [...stored(doc).values()].filter(isFile)
  const text = (kind: string, content: Y.Text, props: Record<string, unknown> = {}) =>
    addBlock(doc, kind, { "prop:type": kind === "affine:list" ? "bulleted" : "text", "prop:text": content, ...props })
  if (what === "list") made = text("affine:list", new Y.Text(words(round)))
  else if (what === "file") made = addBlock(doc, "affine:attachment", { "prop:sourceId": `src${round.next++}x`, "prop:name": `${token(round)}.pdf` })
  else if (what === "image") made = addBlock(doc, "affine:image", { "prop:sourceId": `img${round.next++}x`, "prop:caption": token(round) })
  else if (what === "web") {
    const address = `https://example.com/p${round.next++}x${dice.below(2) ? pick(dice, ENDINGS) : ""}`
    made = addBlock(doc, "affine:image", { "prop:sourceId": address, "prop:caption": token(round) })
  } else if (what === "link" && files.length) {
    // A person's line that is only a link to one of the note's files.
    const file = pick(dice, files)
    const link = new Y.Doc().getText()
    link.insert(0, token(round), { link: round.options.fileAddress(String(file.get("prop:sourceId"))) })
    const copy = new Y.Text()
    copy.applyDelta(link.toDelta())
    made = text("affine:paragraph", copy)
  } else made = text("affine:paragraph", new Y.Text(words(round)))
  kids(stored(doc).get(holder)!).push([made.get("sys:id") as string])
  // A line nobody has written in, which the text does not show.
  if (depth < 2 && dice.below(8) === 0) {
    const empty = addBlock(doc, "affine:paragraph", { "prop:type": "text", "prop:text": new Y.Text() })
    kids(made).push([empty.get("sys:id") as string])
  }
  if (what === "list" && depth < 2) for (let n = dice.below(3) === 0 ? 1 + dice.below(2) : 0; n > 0; n--) make(round, made.get("sys:id") as string, depth + 1)
}

const titleKeyOf = (kind: string): string => (kind === "affine:image" ? "prop:caption" : "prop:name")
const titleKey = (block: Stored): string => titleKeyOf(flavour(block))

function build(seed: number): Round {
  const dice = random(seed)
  const doc = new Y.Doc()
  doc.clientID = 1 + dice.below(1 << 30)
  const base = BASES[dice.below(2)]
  const round: Round = { dice, doc, next: 0, options: { fileAddress: (source) => base + source } }
  doc.transact(() => {
    ensureRoot(doc, "Plan")
    ensureSurface(doc)
    const page = addNote(doc, "both", "[0,0,800,95]").get("sys:id") as string
    for (let n = 3 + dice.below(5); n > 0; n--) make(round, page, 0)
    const card = addNote(doc, "edgeless", "[900,0,498,92]")
    const words_ = addBlock(doc, "affine:paragraph", { "prop:type": "text", "prop:text": new Y.Text(words(round)) })
    kids(card).push([words_.get("sys:id") as string])
    // A file may have a second block, on the page or on the card.
    for (const one of [...stored(doc).values()].filter(isFile)) {
      if (dice.below(3)) continue
      // One source may be both a picture and an attached file.
      const other = flavour(one) === "affine:image" ? "affine:attachment" : "affine:image"
      const kind = dice.below(3) || isWeb(String(one.get("prop:sourceId"))) ? flavour(one) : other
      const copy = addBlock(doc, kind, { "prop:sourceId": one.get("prop:sourceId"), [titleKeyOf(kind)]: one.get(titleKey(one)) })
      kids(dice.below(2) ? card : stored(doc).get(page)!).push([copy.get("sys:id") as string])
    }
  })
  return round
}

/** Takes a block out of its list. */
function unlist(doc: Y.Doc, id: string): void {
  const list = kids(stored(doc).get(parentOf(doc, id))!)
  list.delete(list.toArray().indexOf(id), 1)
}

/** One thing a person does, as the editor does it. Notes the blocks it was done to. */
interface Theirs {
  /** The blocks somebody did something to. */
  done: Set<string>
  titled: Set<string>
  /** Those somebody moved. */
  shifted: Set<string>
}

function act(round: Round, doc: Y.Doc, { done, titled, shifted }: Theirs, log: string[]): void {
  const { dice } = round
  const page = pageCard(doc)
  const ids = [...under(doc, page), ...under(doc, noteShown(doc, true))]
  if (!ids.length) return
  const id = pick(dice, ids)
  const block = stored(doc).get(id)!
  const holder = parentOf(doc, id)
  const at = kids(stored(doc).get(holder)!).toArray().indexOf(id)
  const what = dice.below(7)
  const said = String(block.get("prop:text") ?? block.get("prop:name") ?? block.get("prop:caption"))
  const note = (name: string) => log.push(`someone: ${name} ${said}`)
  if (what === 0) {
    kids(stored(doc).get(holder)!).insert(at + 1, kids(block).toArray())
    unlist(doc, id)
    stored(doc).delete(id)
    done.add(id)
    note("delete")
  } else if (what === 1 && !isFile(block)) {
    const kind = flavour(block) === "affine:list" ? "affine:paragraph" : "affine:list"
    const made = addBlock(doc, kind, { "prop:type": kind === "affine:list" ? "bulleted" : "text", "prop:text": (block.get("prop:text") as Y.Text).clone() })
    kids(made).push(kids(block).toArray())
    kids(stored(doc).get(holder)!).insert(at, [made.get("sys:id") as string])
    unlist(doc, id)
    stored(doc).delete(id)
    done.add(id)
    note("turn")
  } else if (what === 2) {
    const inside = [id, ...under(doc, id)]
    const to = pick(dice, ids)
    if (inside.includes(to)) return
    unlist(doc, id)
    const list = kids(stored(doc).get(parentOf(doc, to))!)
    list.insert(list.toArray().indexOf(to) + dice.below(2), [id])
    for (const one of inside) {
      done.add(one)
      shifted.add(one)
    }
    note("move")
  } else if (what === 6) {
    const text = block.get("prop:text")
    const to = pick(dice, ids)
    if (!(text instanceof Y.Text) || [id, ...under(doc, id)].includes(to) || isFile(stored(doc).get(to)!)) return
    note("empty and put under another")
    text.delete(0, text.length)
    unlist(doc, id)
    kids(stored(doc).get(to)!).push([id])
    // What it holds went along.
    for (const one of [id, ...under(doc, id)]) {
      done.add(one)
      shifted.add(one)
    }
  } else if (what === 3) {
    const made = addBlock(doc, "affine:paragraph", { "prop:type": "text", "prop:text": new Y.Text(words(round)) })
    kids(stored(doc).get(page)!).push([made.get("sys:id") as string])
    log.push(`someone: add at the end ${String(made.get("prop:text"))}`)
  } else if (isFile(block)) {
    block.set(titleKey(block), `${String(block.get(titleKey(block)) ?? "")} ${token(round)}`)
    done.add(id)
    titled.add(id)
    note("caption")
  } else if (block.get("prop:text") instanceof Y.Text) {
    const text = block.get("prop:text") as Y.Text
    text.insert(text.length, ` ${token(round)}`)
    done.add(id)
    note("type in")
  }
}

/** A line of the text, with the block it was read from. */
interface Line {
  id: string | null
  indent: number
  marker: string
  body: string
  /** No blank line before it. */
  tight: boolean
}

const linesOf = (markdown: string, owners: Record<number, string>): Line[] => {
  let tight = false
  return markdown.split("\n").flatMap((line, i) => {
    if (!line.trim()) {
      tight = false
      return []
    }
    const [, indent, marker, body] = /^( *)(- )?(.*)$/.exec(line)!
    const found = { id: owners[i + 1] ?? null, indent: indent.length, marker: marker ?? "", body, tight: i > 0 && tight }
    tight = true
    return [found]
  })
}

const render = (lines: Line[]): string =>
  lines.map((line, i) => `${i === 0 ? "" : line.tight ? "\n" : "\n\n"}${" ".repeat(line.indent)}${line.marker}${line.body}`).join("")

const LINK = /^(!?)\[([^\]]*)\]\(([^)]*)\)$/

/** The line each line hangs under, going by the indents. */
const holders = (lines: Line[]): (Line | null)[] =>
  lines.map((line, i) => lines.slice(0, i).reverse().find((other) => other.indent < line.indent && other.marker !== "") ?? null)

const FILE = /^!\[[^\]]*\]\([^)]*\)$/

/** The canvas block of a note with one card: its name, and the card's lines. */
function cardOf(markdown: string): { page: string; name: string; lines: string[] } {
  const [, page, name, text] = /^([\s\S]*?)\n\n```canvas\ncard ([\w-]+): (.*)\n```$/.exec(markdown)!
  return { page, name, lines: text.split("\\n").filter(Boolean) }
}

const renderAll = (lines: Line[], name: string, held: string[]): string =>
  `${render(lines)}\n\n\`\`\`canvas\ncard ${name}:${held.length ? ` ${held.join("\\n\\n")}` : ""}\n\`\`\``

/** Several edits to the lines. Gives the blocks whose lines were touched, and those moved and nothing else. */
function agent(round: Round, lines: Line[], held: string[], log: string[]): { touched: Set<string>; moved: Set<string> } {
  const { dice } = round
  const touched = new Set<string>()
  const moved = new Set<string>()
  const touch = (...all: (Line | undefined)[]) => all.forEach((line) => line?.id && touched.add(line.id))
  for (let n = 2 + dice.below(4); n > 0 && lines.length; n--) {
    const at = dice.below(lines.length)
    const line = lines[at]
    const what = dice.below(16)
    const link = LINK.exec(line.body)
    const kinds = ["remove", "move", "add", "join", "split", "blank", "rename", "to sentence", "indent", "reword", "to card", "from card", "copy", "drop the mark of", "readdress", "keep only"]
    log.push(`${kinds[what]} ${line.body}`)
    // A line and what hangs under it go together, and nothing is put between them: the text would read as other blocks.
    const until = lines.findIndex((other, i) => i > at && other.indent <= line.indent)
    const size = (until < 0 ? lines.length : until) - at
    if (what === 0) {
      touch(...lines.splice(at, size))
    } else if (what === 1) {
      const subtree = lines.splice(at, size)
      subtree.flatMap((one) => one.id ?? []).forEach((id) => moved.add(id))
      const places = [...lines.keys(), lines.length].filter((i) => !lines[i]?.indent)
      const to = pick(dice, places)
      if (lines[to]) lines[to] = { ...lines[to], tight: false }
      const top = subtree.map((one, i) => ({ ...one, indent: one.indent - line.indent, tight: i > 0 && one.tight }))
      lines.splice(to, 0, ...top)
    } else if (what === 2 && line.marker && dice.below(2)) {
      lines.splice(at + 1, 0, { id: null, indent: line.indent + 2, marker: "- ", body: words(round), tight: true })
    } else if (what === 2 && !line.indent) {
      lines.splice(at, 0, { id: null, indent: 0, marker: "", body: words(round), tight: false })
      lines[at + 1] = { ...lines[at + 1], tight: false }
    } else if (what === 3 && at > 0) {
      line.tight = true
      touch(line, lines[at - 1])
    } else if (what === 4 && !link && !line.indent && !line.marker && line.body.includes(" ")) {
      const cut = line.body.indexOf(" ")
      touch(line)
      lines.splice(at, 1, { ...line, body: line.body.slice(0, cut) }, { ...line, id: null, body: line.body.slice(cut + 1), tight: false })
    } else if (what === 5) {
      line.tight = false
    } else if (what === 6 && link) {
      line.body = `${link[1]}[${token(round)}](${link[3]})`
      touch(line)
    } else if (what === 7 && link) {
      line.body = `see [${link[2]}](${link[3]}) now`
      touch(line)
    } else if (what === 8 && line.marker && lines[at - 1]?.marker && lines[at - 1].indent === line.indent) {
      line.indent += 2
      line.tight = true
      touch(line)
    } else if (what === 9 && !link) {
      line.body += ` ${token(round)}`
      touch(line)
    } else if (what === 10 && FILE.test(line.body) && size === 1) {
      held.push(line.body)
      touch(...lines.splice(at, 1))
    } else if (what === 11 && !line.indent && held.some((one) => FILE.test(one))) {
      const [body] = held.splice(held.findIndex((one) => FILE.test(one)), 1)
      lines.splice(at, 0, { id: null, indent: 0, marker: "", body, tight: false })
      lines[at + 1] = { ...lines[at + 1], tight: false }
    } else if (what === 12 && FILE.test(line.body) && !line.indent) {
      lines.splice(at, 0, { ...line, id: null, tight: false })
      lines[at + 1] = { ...lines[at + 1], tight: false }
    } else if (what === 13 && link && link[1] && link[3].endsWith("#file")) {
      line.body = `![${link[2]}](${link[3].slice(0, -"#file".length)})`
      touch(line)
    } else if (what === 14 && link && link[1] && isWeb(link[3]) && !link[3].includes("/notes/")) {
      const ending = ENDINGS.find((one) => link[3].endsWith(one))
      const address = ending && dice.below(2) ? link[3].slice(0, -ending.length) : `${link[3]}${pick(dice, ENDINGS)}`
      line.body = `![${link[2]}](${address})`
      touch(line)
    } else if (what === 15) {
      const only = lines.splice(at, size).map((one, i) => ({ ...one, indent: one.indent - line.indent, tight: i > 0 && one.tight }))
      touch(...lines.splice(0, lines.length, ...only))
    }
  }
  // A line left with no blank line before it, however it came to be, runs on from the one above.
  lines.forEach((line, i) => {
    if (i && line.tight && !line.marker) touch(line, lines[i - 1])
  })
  return { touched, moved }
}

interface Before {
  flavour: string
  source: string
  under: string[]
}

const shot = (doc: Y.Doc): Map<string, Before> =>
  new Map(under(doc, pageCard(doc)).map((id) => [id, { flavour: flavour(stored(doc).get(id)!), source: String(stored(doc).get(id)!.get("prop:sourceId") ?? ""), under: under(doc, id) }]))

/** Every file and picture block, on the page or a card. */
const filesIn = (doc: Y.Doc): Map<string, string> =>
  new Map([...stored(doc)].filter(([, one]) => isFile(one)).map(([id, one]) => [id, String(one.get("prop:sourceId"))]))

/** What may put a line out of order. */
const TURNED = "a turned line that cannot be gone by"
const SWAPPED = "two lines that changed places, the other taken as moved"

/** The length of the longest order both lists have. */
function common(a: string[], b: string[]): number {
  const row = Array<number>(b.length + 1).fill(0)
  for (const one of a) {
    let corner = 0
    b.forEach((other, j) => {
      const above = row[j + 1]
      row[j + 1] = one === other ? corner + 1 : Math.max(above, row[j])
      corner = above
    })
  }
  return row[b.length]
}

/** How often each word stands in these. */
function counts(texts: string[]): Map<string, number> {
  const found = new Map<string, number>()
  for (const word of texts.flatMap((text) => text.match(/w\d+ß/g) ?? [])) found.set(word, (found.get(word) ?? 0) + 1)
  return found
}

const wordsIn = (doc: Y.Doc, keys: string[]): Map<string, number> =>
  counts([...stored(doc).values()].flatMap((block) => keys.map((key) => String(block.get(key) ?? ""))))
const SAID = ["prop:text", "prop:name", "prop:caption"]

interface Played {
  wrong: [string, string][]
  /** The allowed things that put a line out of order. */
  allowed: Set<string>
}

/** One round: the invariants it broke, each with what was done. Null where the two people left no tree. */
function play(seed: number): Played | null {
  const round = build(seed)
  const { dice, doc, options } = round
  const read = readNote(doc, options)
  const log: string[] = []
  const theirs: Theirs = { done: new Set(), titled: new Set(), shifted: new Set() }
  const { done, titled, shifted } = theirs
  const people = Array.from({ length: dice.below(3) }, () => person(doc))
  // Yjs picks these at random, and they decide who wins between edits made at once: a seed is to play out the same.
  for (const [i, one] of people.entries()) one.doc.clientID = 1 + ((doc.clientID + i + 1) % (1 << 30))
  for (const one of people) for (let n = 1 + dice.below(2); n > 0; n--) act(round, one.doc, theirs, log)
  for (const one of people) one.send()
  if (findBreaks(doc).length) return null
  // What is under a block somebody has moved went with it.
  for (const id of [...shifted]) if (stored(doc).has(id)) for (const child of under(doc, id)) shifted.add(child)
  const canvas = cardOf(read.markdown)
  const original = linesOf(canvas.page, read.page)
  const lines = original.map((line) => ({ ...line }))
  const held = [...canvas.lines]
  const { touched, moved } = agent(round, lines, held, log)
  const sent = renderAll(lines, canvas.name, held)
  const allowed = new Set<string>()
  if (sent === read.markdown) return { wrong: [], allowed }
  const before = shot(doc)
  const files = filesIn(doc)
  const atSave = [...stored(doc)].map(([id, block]) => ({ id, isList: flavour(block) === "affine:list", text: String(block.get("prop:text") ?? "") }))
  const had = { said: wordsIn(doc, SAID), text: wordsIn(doc, ["prop:text"]) }
  const context = () => `${JSON.stringify(read.markdown)}\n  did ${log.join("; ")}\n  sent ${JSON.stringify(sent)}\n  now ${JSON.stringify(readNote(doc, options).markdown)}`
  let saved: ReturnType<typeof saveNote>
  try {
    saved = saveNote(doc, read, sent, options)
  } catch (error) {
    return { wrong: [["threw", `${(error as Error).stack}\n${JSON.stringify(read.markdown)}\n  did ${log.join("; ")}`]], allowed }
  }
  if (findBreaks(doc).length) return { wrong: [["broke the tree", JSON.stringify(findBreaks(doc))]], allowed }
  const after = shot(doc)
  const wrong: [string, string][] = []
  const fail = (name: string, detail = "") => wrong.push([name, `${detail}\n  ${context()}`])

  const removed = new Set(saved.removed.map((one) => one.id))
  const left = filesIn(doc)
  const standing = new Set(left.values())
  for (const [id, source] of files) {
    if (left.has(id)) {
      if (left.get(id) !== source) fail("a block has another file", source)
      continue
    }
    if (!removed.has(id) && !standing.has(source)) fail("a file went unsaid", source)
    if (!isWeb(source) && sent.includes(options.fileAddress(source)) && !standing.has(source)) fail("the last block of a file went though its address was sent", source)
    if (titled.has(id)) fail("a file somebody had captioned went", source)
  }
  for (const one of saved.removed) if (standing.has(files.get(one.id)!)) fail("a file that is still there is listed as removed", one.address)
  const written = new Set([read.page, ...Object.values(read.cards)].flatMap((owners) => Object.values(owners)))
  const kept = new Set(saved.broughtBack.filter(({ was: id, now }) => id === now && stored(doc).has(now)).flatMap(({ now }) => under(doc, now)))
  for (const [id, source] of files) {
    if (!isWeb(source) || !left.has(id) || titled.has(id) || kept.has(id) || !written.has(id)) continue
    // Kept for what somebody has put under it, or written in there.
    if (under(doc, id).some((child) => done.has(child) || !read.blocks.includes(child))) continue
    const line = new RegExp(`!\\[[^\\]]*\\]\\(${source.replace(/[.?*+^$()|[\]{}\\]/g, "\\$&")}\\)`)
    if (!line.test(sent)) fail("a picture from the internet stayed though its line went", source)
  }
  for (const [id, was] of before) {
    const now = after.get(id)
    if (now && now.flavour !== was.flavour && !touched.has(id)) fail("a block changed its kind", `${was.flavour} is ${now.flavour}`)
  }

  // A block is where the text has it, or has not been moved, when nothing was done to it or to what it hangs under.
  const [was, is] = [holders(original), holders(lines)]
  const chain = (all: Line[], above: (Line | null)[], line: Line): string => {
    const holder = above[all.indexOf(line)]
    return holder ? `${holder.id}/${chain(all, above, holder)}` : ""
  }
  // Of two lines that say the same, either block may stand for either.
  const twin = (line: Line) => [original, lines].some((all) => all.filter((other) => other.body === line.body).length > 1)
  const still = (line: Line): boolean => {
    const old = original.find((other) => other.id === line.id)
    if (!line.id || !old || twin(line) || touched.has(line.id) || moved.has(line.id) || done.has(line.id)) return false
    return before.has(line.id) && chain(original, was, old) === chain(lines, is, line)
  }
  const order = [...after.keys()]
  const says = (id: string): string => ["prop:text", "prop:name", "prop:caption"].map((key) => String(stored(doc).get(id)!.get(key) ?? "")).join(" ")
  /** The block a line stands as, where no other could be meant. */
  const standsAs = (line: Line): string | undefined => {
    const first = /w\d+ß/.exec(line.body)?.[0]
    if (!first || lines.filter((other) => other.body.includes(first)).length > 1) return undefined
    const found = order.filter((id) => says(id).includes(first))
    return found.length === 1 ? found[0] : undefined
  }
  const agentMoved = (line: Line): boolean => {
    const old = original.find((other) => other.id === line.id)
    return line.id !== null && (moved.has(line.id) || !old || chain(original, was, old) !== chain(lines, is, line))
  }
  const [then, now] = [original, lines].map((all) => all.flatMap((line) => line.id ?? []))
  const longest = common(then, now)
  // Of two that changed places the text does not say which moved.
  const swapped = (line: Line): boolean =>
    line.id !== null && then.includes(line.id) && common(then.filter((id) => id !== line.id), now.filter((id) => id !== line.id)) === longest
  // Turned by somebody, and not to be found: typed in as well, turned back, or alike another. Neither its length nor
  // where it stands is a reason.
  const turned = (line: Line): boolean => {
    const old = original.find((other) => other.id === line.id)
    const block = line.id && !before.has(line.id) ? standsAs(line) : undefined
    if (!old || !block) return false
    const is = stored(doc).get(block)!
    const sameKind = (flavour(is) === "affine:list") === (old.marker !== "")
    const twin = original.filter((other) => other.body === old.body).length > 1
    return String(is.get("prop:text") ?? "") !== old.body || sameKind || twin
  }
  const kindOf = (line: Line): string | null => {
    // A swap first: it puts a turned line out of order however long that is.
    if (swapped(line)) return SWAPPED
    return turned(line) ? TURNED : null
  }
  const excused = (...involved: Line[]): boolean => {
    const kind = involved.map(kindOf).find((one) => one !== null)
    if (kind) allowed.add(kind)
    return kind !== undefined
  }

  const anchors = lines.filter((line) => still(line) && after.has(line.id!))
  const ids = new Set(anchors.map((line) => line.id!))
  /** Whether a line between this one and the anchor before it was moved by a person: what follows it goes along. */
  const followsAMoved = (line: Line): boolean => {
    for (let i = lines.indexOf(line) - 1; i >= 0; i--) {
      const id = lines[i].id
      if (id && ids.has(id)) return false
      // Of two lines that say the same, either block may be the one that was moved.
      if (lines.some((other) => other.body === lines[i].body && other.id && done.has(other.id))) return true
    }
    return false
  }
  /** New lines that went along with one somebody had moved. */
  const along = new Set<Line>()
  // Of two lines that say the same, either block may be the one that was moved.
  const wentAlong = (line: Line): boolean =>
    along.has(line) || shifted.has(standsAs(line)!) || lines.some((other) => other.body === line.body && shifted.has(other.id!))
  lines.forEach((line, n) => {
    // A line that runs on from the one above is no block of its own.
    if (line.id || (n > 0 && line.tight && !line.marker)) return
    const made = standsAs(line)
    // New words in a removed line's block stay with it where somebody has moved it, or moved what they come after. A
    // file's line may be any of the blocks it has.
    if (!made || (before.has(made) && (followsAMoved(line) || shifted.has(made) || isFile(stored(doc).get(made)!)))) return
    // Under the line it was written under or, that one gone, the nearest over it that stands.
    let holder = is[n]
    while (holder && !standsAs(holder) && !excused(holder)) holder = is[lines.indexOf(holder)]
    const held = holder && standsAs(holder)
    if (held && parentOf(doc, made) !== held && !excused(holder!)) fail("a new line is not under the line it was written under", line.body)
    /** The line and those over it that it runs on from, which may be one block. */
    const run = (k: number): Line[] => (k > 0 && lines[k].tight && !lines[k].marker ? [lines[k], ...run(k - 1)] : [lines[k]])
    let nearest = true
    for (let k = n - 1; k >= 0; k--) {
      const beside = is[k] === is[n] || lines[k] === is[n]
      // What is written after a line somebody has moved goes along with it, however deep that one was, and so on.
      if ((nearest || beside) && run(k).some(wentAlong)) return void along.add(line)
      if (standsAs(lines[k])) nearest = false
      if (!beside) continue
      const earlier = standsAs(lines[k])
      if (!earlier || earlier === made) continue
      const [from, to] = [order.indexOf(earlier), order.indexOf(made)]
      // What it hangs under is gone by too.
      const over = is[n] ? [is[n]!] : []
      if (to < from) return excused(lines[k], ...over) ? undefined : fail("a new line is before the line it was written after", line.body)
      const between = new Set(order.slice(from + 1, to))
      for (let m = n + 1; m < lines.length; m++) {
        const later = lines[m]
        const block = standsAs(later)
        // A new block written after a line somebody has moved goes along with that.
        if (block && !before.has(block) && lines.slice(n + 1, m).some((one) => shifted.has(one.id!))) continue
        if (block && between.has(block) && !shifted.has(block) && !shifted.has(later.id!) && !agentMoved(later) && !excused(lines[k], later, ...over)) fail("a line written after a new line is before it", `${line.body} | ${later.body}`)
      }
      return
    }
    // Nothing before it stands, so it goes before what comes after.
    for (const later of lines.slice(n + 1)) {
      const block = standsAs(later)
      if (!block || is[lines.indexOf(later)] !== is[n] || shifted.has(block) || !later.id || shifted.has(later.id) || agentMoved(later) || twin(later)) continue
      if (order.indexOf(block) < order.indexOf(made) && !excused(later)) fail("a new line with none before it is after the next", `${line.body} | ${later.body}`)
      return
    }
  })

  const sequence = (all: Map<string, Before>) => [...all.keys()].filter((id) => ids.has(id))
  const inOrder = original.filter((line) => line.id && ids.has(line.id)).map((line) => line.id!)
  const listed = anchors.map((line) => line.id!)
  // Nothing is lost or doubled. What the save said it kept or put back may stand twice, as
  // may a file beside a link to it, and of two lines alike either may be the one that went.
  /** Whether the agent only added words at the end of a line somebody turned, which is there to be found. */
  const foundAgain = (old: Line): boolean => {
    const at = lines.findIndex((other) => other.id === old.id)
    const [line, next] = [lines[at], lines[at + 1]]
    const runsOn = (one: Line | undefined): boolean => one !== undefined && one.tight && !one.marker
    if (!line?.body.startsWith(`${old.body} `) || line.marker !== old.marker || runsOn(line) || runsOn(next)) return false
    if (old.body.length < 16 || lines.filter((other) => other.body.includes(old.body)).length > 1) return false
    const holding = atSave.filter((one) => one.text.includes(old.body))
    return holding.length === 1 && holding[0].text === old.body && !read.blocks.includes(holding[0].id) && holding[0].isList !== (old.marker !== "")
  }
  const checkWords = () => {
    const back = new Set(saved.broughtBack.flatMap(({ now }) => (stored(doc).has(now) ? [now, ...under(doc, now)] : [now])))
    const once = counts([...stored(doc)].filter(([id]) => !back.has(id)).map(([, block]) => String(block.get("prop:text") ?? "")))
    const [said, sends, wasRead] = [wordsIn(doc, SAID), counts([sent.replace(/\\n/g, "\n")]), counts([read.markdown.replace(/\\n/g, "\n")])]
    // Split or joined by the agent while somebody turned it, or not to be found again, a line may stand both ways.
    const bothWays = counts(original.filter((line) => line.id && !before.has(line.id) && touched.has(line.id) && !foundAgain(line)).map((line) => line.body))
    for (const word of new Set([...had.said.keys(), ...sends.keys()])) {
      const due = sends.has(word) ? had.said.has(word) || !wasRead.has(word) : !wasRead.has(word)
      if (due && !said.has(word) && (wasRead.get(word) ?? 0) < 2) fail("a word was lost", word)
      if (!bothWays.has(word) && (once.get(word) ?? 0) > Math.max(had.text.get(word) ?? 0, sends.get(word) ?? 0)) fail("a word was doubled", word)
    }
  }
  // What the text itself reorders (two that changed places around them) is not the merge's.
  if (listed.join() !== inOrder.join() || sequence(before).join() !== inOrder.join()) {
    checkWords()
    return { wrong, allowed }
  }
  const got = sequence(after)
  if (got.join() !== inOrder.join()) {
    const strict = new Set(anchors.filter((line) => kindOf(line) === null).map((line) => line.id!))
    const [wanted, have] = [inOrder, got].map((all) => all.filter((id) => strict.has(id)).join())
    if (wanted !== have) fail("blocks nobody moved changed order", `${inOrder} is ${got}`)
    else {
      const astray = anchors.filter((line) => inOrder.some((id) => inOrder.indexOf(id) < inOrder.indexOf(line.id!) !== got.indexOf(id) < got.indexOf(line.id!)))
      for (const line of astray) excused(line)
    }
  }

  const rankOf = (all: string[], id: string) => all.slice(0, all.indexOf(id)).filter((one) => ids.has(one)).length
  const sentRank = (line: Line) => lines.slice(0, lines.indexOf(line)).filter((one) => one.id && ids.has(one.id)).length
  for (const line of lines) {
    if (followsAMoved(line)) continue
    if (line.id && moved.has(line.id) && !twin(line) && !touched.has(line.id) && !done.has(line.id) && after.has(line.id) && before.has(line.id)) {
      const rank = rankOf(order, line.id)
      if (rank === sentRank(line) || rank === rankOf([...before.keys()], line.id)) continue
      fail("a moved block is neither where sent nor where it was", line.body)
    }
  }

  for (const { was: id, now } of saved.broughtBack) {
    if (id !== now || !before.has(id) || !after.has(id)) continue
    // What hung under a line the agent moved out went along with that. One of the card's was the card's to take out.
    const out = new Set([...moved, ...lines.filter(agentMoved).map((line) => line.id!)].flatMap((one) => [one, ...(before.get(one)?.under ?? [])]))
    const ofCard = new Set(Object.values(read.cards).flatMap((owners) => Object.values(owners)))
    const lost = before.get(id)!.under.filter((child) => !after.has(child) && !out.has(child) && !ofCard.has(child))
    const agentRemoved = lines.some((line) => line.id === id)
    if (lost.length && !agentRemoved) fail("a kept block lost what was under it", `${before.get(id)!.flavour} ${id} lost ${lost.map((child) => `${before.get(child)?.flavour} ${child}`).join()}`)
  }
  checkWords()
  return { wrong, allowed }
}

describe("whatever is sent", () => {
  it(`keeps files, kinds and places, over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 200 }, () => {
    const found = new Map<string, { seed: number; detail: string; count: number }>()
    let played = 0
    const allowed = new Map<string, number>()
    for (let i = 0; i < ROUNDS; i++) {
      const seed = SEED + i * 7919
      const round = play(seed)
      if (round) played++
      for (const kind of round?.allowed ?? []) allowed.set(kind, (allowed.get(kind) ?? 0) + 1)
      for (const [name, detail] of round?.wrong ?? []) {
        const had = found.get(name)
        const better = !had || detail.length < had.detail.length
        found.set(name, { seed: better ? seed : had.seed, detail: better ? detail : had.detail, count: (had?.count ?? 0) + 1 })
      }
    }
    console.log(`notes markdown invariants: seed ${SEED}, ${ROUNDS} rounds, out of order as allowed: ${JSON.stringify(Object.fromEntries(allowed))}`)
    expect(played).toBeGreaterThan(ROUNDS / 2)
    const report = [...found].map(([name, one]) => `== ${name} (${one.count}), smallest NOTES_MARKDOWN_SEED=${one.seed}\n${one.detail}`)
    expect(report.join("\n"), report.join("\n")).toBe("")
  })
})
