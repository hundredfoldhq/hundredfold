/**
 * What must hold after any save, whatever the merge does inside. An agent makes several edits to the text in one save
 * (removing, moving, joining, splitting, renaming, rewording, indenting, blank lines) while one or two people remove,
 * turn, move, add and type. Only the text and the stored blocks are looked at. `NOTES_MARKDOWN_ROUNDS` and
 * `NOTES_MARKDOWN_SEED` as in `rounds.test.ts`.
 *
 * - A file or picture whose address is anywhere in what was sent is still there. One that goes is named in the answer.
 * - A block keeps its kind unless the agent rewrote its line.
 * - Blocks nobody moved keep their order. One the agent moved is where it was sent, or where it was. A new line is
 *   where it was written.
 * - A block that is kept against the agent's removal keeps everything under it.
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
const parentOf = (doc: Y.Doc, id: string): string => [...stored(doc)].find(([, one]) => kids(one)?.toArray().includes(id))![0]
const pageCard = (doc: Y.Doc): string =>
  [...stored(doc)].find(([, one]) => flavour(one) === "affine:note" && one.get("prop:displayMode") !== "edgeless")![0]

/** The ids under `id` in reading order. */
const under = (doc: Y.Doc, id: string): string[] =>
  (kids(stored(doc).get(id)!)?.toArray() ?? []).flatMap((child) => [child, ...under(doc, child)])

function make(round: Round, holder: string, depth: number): void {
  const { dice, doc } = round
  const what = pick(dice, depth ? ["list", "list", "paragraph", "file", "image"] : ["paragraph", "paragraph", "list", "list", "file", "file", "image", "link"])
  let made: Stored
  const files = [...stored(doc).values()].filter(isFile)
  const text = (kind: string, content: Y.Text, props: Record<string, unknown> = {}) =>
    addBlock(doc, kind, { "prop:type": kind === "affine:list" ? "bulleted" : "text", "prop:text": content, ...props })
  if (what === "list") made = text("affine:list", new Y.Text(words(round)))
  else if (what === "file") made = addBlock(doc, "affine:attachment", { "prop:sourceId": `src${round.next++}x`, "prop:name": `${token(round)}.pdf` })
  else if (what === "image") made = addBlock(doc, "affine:image", { "prop:sourceId": `img${round.next++}x`, "prop:caption": token(round) })
  else if (what === "link" && files.length) {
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
  })
  return round
}

/** Takes a block out of its list. */
function unlist(doc: Y.Doc, id: string): void {
  const list = kids(stored(doc).get(parentOf(doc, id))!)
  list.delete(list.toArray().indexOf(id), 1)
}

/** One thing a person does, as the editor does it. Notes the blocks it was done to. */
function act(round: Round, doc: Y.Doc, done: Set<string>, log: string[]): void {
  const { dice } = round
  const page = pageCard(doc)
  const ids = under(doc, page)
  if (!ids.length) return
  const id = pick(dice, ids)
  const block = stored(doc).get(id)!
  const holder = parentOf(doc, id)
  const at = kids(stored(doc).get(holder)!).toArray().indexOf(id)
  const what = dice.below(6)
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
    for (const one of inside) done.add(one)
    note("move")
  } else if (what === 3) {
    const made = addBlock(doc, "affine:paragraph", { "prop:type": "text", "prop:text": new Y.Text(words(round)) })
    kids(stored(doc).get(page)!).push([made.get("sys:id") as string])
    log.push(`someone: add at the end ${String(made.get("prop:text"))}`)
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

/** Several edits to the lines. Gives the blocks whose lines were touched, and those moved and nothing else. */
function agent(round: Round, lines: Line[], log: string[]): { touched: Set<string>; moved: Set<string> } {
  const { dice } = round
  const touched = new Set<string>()
  const moved = new Set<string>()
  const touch = (...all: (Line | undefined)[]) => all.forEach((line) => line?.id && touched.add(line.id))
  for (let n = 2 + dice.below(4); n > 0 && lines.length; n--) {
    const at = dice.below(lines.length)
    const line = lines[at]
    const what = dice.below(10)
    const link = LINK.exec(line.body)
    log.push(`${["remove", "move", "add", "join", "split", "blank", "rename", "to sentence", "indent", "reword"][what]} ${line.body}`)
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

/** One round: the invariants it broke, each with what was done. Null where the two people left no tree. */
function play(seed: number): [string, string][] | null {
  const round = build(seed)
  const { dice, doc, options } = round
  const read = readNote(doc, options)
  const log: string[] = []
  const done = new Set<string>()
  const people = Array.from({ length: dice.below(3) }, () => person(doc))
  for (const one of people) for (let n = 1 + dice.below(2); n > 0; n--) act(round, one.doc, done, log)
  for (const one of people) one.send()
  if (findBreaks(doc).length) return null
  const original = linesOf(read.markdown, read.page)
  const lines = original.map((line) => ({ ...line }))
  const { touched, moved } = agent(round, lines, log)
  const sent = render(lines)
  if (sent === read.markdown) return []
  const before = shot(doc)
  const context = () => `${JSON.stringify(read.markdown)}\n  did ${log.join("; ")}\n  sent ${JSON.stringify(sent)}\n  now ${JSON.stringify(readNote(doc, options).markdown)}`
  let saved: ReturnType<typeof saveNote>
  try {
    saved = saveNote(doc, read, sent, options)
  } catch (error) {
    return [["threw", `${(error as Error).stack}\n${JSON.stringify(read.markdown)}\n  did ${log.join("; ")}`]]
  }
  if (findBreaks(doc).length) return [["broke the tree", JSON.stringify(findBreaks(doc))]]
  const after = shot(doc)
  const wrong: [string, string][] = []
  const fail = (name: string, detail = "") => wrong.push([name, `${detail}\n  ${context()}`])

  const removed = new Set(saved.removed.map((one) => one.id))
  /** A file stays while its address is sent, and one that goes is named. */
  const file = (id: string, was: Before): void => {
    const now = after.get(id)
    if (!sent.includes(options.fileAddress(was.source))) {
      if (!now && !removed.has(id)) fail("a file went unsaid", was.source)
    } else if (now?.source !== was.source || now.flavour !== was.flavour) fail("a file went though its address was sent", was.source)
  }
  for (const [id, was] of before) {
    const now = after.get(id)
    if (was.source) file(id, was)
    if (now && now.flavour !== was.flavour && !touched.has(id)) fail("a block changed its kind", `${was.flavour} is ${now.flavour}`)
  }

  // A block is where the text has it, or has not been moved, when nothing was done to it or to what it hangs under.
  const [was, is] = [holders(original), holders(lines)]
  const chain = (all: Line[], above: (Line | null)[], line: Line): string => {
    const holder = above[all.indexOf(line)]
    return holder ? `${holder.id}/${chain(all, above, holder)}` : ""
  }
  const still = (line: Line): boolean => {
    const old = original.find((other) => other.id === line.id)
    if (!line.id || !old || touched.has(line.id) || moved.has(line.id) || done.has(line.id)) return false
    return before.has(line.id) && chain(original, was, old) === chain(lines, is, line)
  }
  const anchors = lines.filter((line) => still(line) && after.has(line.id!))
  const ids = new Set(anchors.map((line) => line.id!))
  const sequence = (all: Map<string, Before>) => [...all.keys()].filter((id) => ids.has(id))
  const inOrder = original.filter((line) => line.id && ids.has(line.id)).map((line) => line.id!)
  const listed = anchors.map((line) => line.id!)
  // What the text itself reorders (two that changed places around them) is not the merge's.
  if (listed.join() !== inOrder.join()) return wrong
  if (sequence(before).join() !== inOrder.join()) return wrong
  if (sequence(after).join() !== inOrder.join()) fail("blocks nobody moved changed order", `${inOrder} is ${sequence(after)}`)

  const order = [...after.keys()]
  const rankOf = (all: string[], id: string) => all.slice(0, all.indexOf(id)).filter((one) => ids.has(one)).length
  const sentRank = (line: Line) => lines.slice(0, lines.indexOf(line)).filter((one) => one.id && ids.has(one.id)).length
  /** Whether a line between this one and the anchor before it was moved by a person: what follows it goes along. */
  const followsAMoved = (line: Line): boolean => {
    for (let i = lines.indexOf(line) - 1; i >= 0; i--) {
      const id = lines[i].id
      if (id && ids.has(id)) return false
      if (id && done.has(id)) return true
    }
    return false
  }
  for (const line of lines) {
    if (followsAMoved(line)) continue
    if (line.id && moved.has(line.id) && !touched.has(line.id) && !done.has(line.id) && after.has(line.id) && before.has(line.id)) {
      const rank = rankOf(order, line.id)
      if (rank !== sentRank(line) && rank !== rankOf([...before.keys()], line.id)) fail("a moved block is neither where sent nor where it was", line.body)
    }
    if (!line.id && !LINK.test(line.body)) {
      const first = line.body.split(" ")[0]
      const made = order.find((id) => !before.has(id) && String(stored(doc).get(id)!.get("prop:text") ?? "").startsWith(first))
      if (made && rankOf(order, made) !== sentRank(line)) fail("a new line is not where it was written", line.body)
    }
  }

  for (const { was: id, now } of saved.broughtBack) {
    if (id !== now || !before.has(id) || !after.has(id)) continue
    const lost = before.get(id)!.under.filter((child) => !after.has(child) && !moved.has(child))
    const agentRemoved = lines.some((line) => line.id === id)
    if (lost.length && !agentRemoved) fail("a kept block lost what was under it", lost.join())
  }
  return wrong
}

describe("whatever is sent", () => {
  it(`keeps files, kinds and places, over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 200 }, () => {
    const found = new Map<string, { seed: number; detail: string; count: number }>()
    let played = 0
    for (let i = 0; i < ROUNDS; i++) {
      const seed = SEED + i * 7919
      const wrong = play(seed)
      if (wrong) played++
      for (const [name, detail] of wrong ?? []) {
        const had = found.get(name)
        const better = !had || detail.length < had.detail.length
        found.set(name, { seed: better ? seed : had.seed, detail: better ? detail : had.detail, count: (had?.count ?? 0) + 1 })
      }
    }
    expect(played).toBeGreaterThan(ROUNDS / 2)
    const report = [...found].map(([name, one]) => `== ${name} (${one.count}), smallest NOTES_MARKDOWN_SEED=${one.seed}\n${one.detail}`)
    expect(report.join("\n"), report.join("\n")).toBe("")
  })
})
