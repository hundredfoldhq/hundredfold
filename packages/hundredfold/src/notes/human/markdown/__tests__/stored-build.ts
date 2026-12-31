/**
 * A random note as it could be stored, not as Markdown would make it: every kind of block under every kind, empty
 * ones too, separators and control characters in every field that holds words, and links to the note's own files.
 */
import * as Y from "yjs"
import { addBlock, addNote, ensurePageNote, ensureRoot, ensureSurface, object } from "../build.js"
import type { WriteOptions } from "../index.js"
import { elementsOf } from "../surface.js"
import { stored, type Stored } from "./fixtures.js"
import { random } from "./random.js"

type Random = ReturnType<typeof random>

const RELATIVE: WriteOptions = { fileAddress: (source) => `/api/human-notes/n1/files/${source}` }
const FULL: WriteOptions = { fileAddress: (source) => `https://gateway.example/notes/n1/files/${source}` }

const pick = <T>(dice: Random, list: readonly T[]): T => list[dice.below(list.length)]
const ODD = ["\u2028", "\u2029", "\r", "\r\n", "\0", "\t", "\n", "👍"] as const
const PLAIN = ["the", "a*b", "[x]", "- y", "1.", "a|b", "`", "<i>", "&amp;", "# h", "> q", "---", "\\n"] as const

export interface Round {
  dice: Random
  doc: Y.Doc
  options: WriteOptions
  /** The addresses the note's files are read at. */
  files: string[]
  next: number
}

/** Words of its own, with something awkward among or round them now and then. */
function words(round: Round): string {
  const { dice } = round
  const own = () => `k${round.next++}ß`
  const out = Array.from({ length: 1 + dice.below(3) }, () =>
    dice.below(5) === 0 ? `${own()}${pick(dice, ODD)}${own()}` : dice.below(8) === 0 ? pick(dice, PLAIN) : own(),
  ).join(" ")
  return dice.below(12) === 0 ? `${pick(dice, ODD)}${out}${pick(dice, ODD)}` : out
}

function text(round: Round): Y.Text {
  const made = new Y.Doc().getText()
  const { dice, files } = round
  if (dice.below(8) === 0) return new Y.Text(pick(dice, ["", " ", "\u2028", "\t"]))
  const content = words(round)
  made.insert(0, content)
  const linked = dice.below(6)
  // A person's line that is only a link to one of the note's files, or words with a link in them.
  if (linked === 0 && files.length) made.format(0, content.length, { link: pick(dice, files) })
  else if (linked === 1) made.format(0, Math.ceil(content.length / 2), { link: `https://a.example/${pick(dice, ["x", "a b", "p\rq"])}` })
  else if (linked === 2) made.format(0, content.length, { [pick(dice, ["bold", "italic", "code", "strike"])]: true })
  const copy = new Y.Text()
  copy.applyDelta(made.toDelta())
  return copy
}

const KINDS = ["paragraph", "paragraph", "list", "list", "code", "divider", "image", "file", "table"] as const

/** Puts a block of any kind, and what is under it, at the end of a holder. */
function block(round: Round, holder: Stored, depth: number): void {
  const { dice, doc } = round
  const kind = pick(dice, KINDS)
  const children = holder.get("sys:children") as Y.Array<string>
  let made: Stored
  if (kind === "paragraph") {
    made = addBlock(doc, "affine:paragraph", { "prop:type": pick(dice, ["text", "text", "quote", "h1", "h3"]) })
    made.set("prop:text", text(round))
  } else if (kind === "list") {
    const type = pick(dice, ["bulleted", "numbered", "todo"])
    made = addBlock(doc, "affine:list", { "prop:type": type, "prop:checked": dice.below(2) === 0, "prop:order": type === "numbered" && dice.below(2) ? 1 + dice.below(7) : null })
    made.set("prop:text", text(round))
  } else if (kind === "code") {
    made = addBlock(doc, "affine:code", { "prop:language": pick(dice, [null, "js", "", `a${pick(dice, ODD)}b`, "Plain Text"]) })
    made.set("prop:text", new Y.Text(dice.below(5) ? words(round) : ""))
  } else if (kind === "divider") made = addBlock(doc, "affine:divider", {})
  else if (kind === "image") {
    const source = pick(dice, [`img${round.next++}`, "https://p.example/c.png", ""])
    made = addBlock(doc, "affine:image", { "prop:sourceId": source, "prop:caption": dice.below(2) ? words(round) : "" })
  } else if (kind === "file") {
    const source = pick(dice, [`src${round.next++}`, `https://files.example/r${round.next++}.pdf`])
    made = addBlock(doc, "affine:attachment", { "prop:sourceId": source, "prop:name": words(round) })
    round.files.push(source.startsWith("https:") ? source : round.options.fileAddress(source))
  } else {
    made = addBlock(doc, "affine:table", {})
    for (const [part, ids] of [["rows", ["r1", "r2"]], ["columns", ["c1", "c2"]]] as const) {
      ids.forEach((id, i) => {
        made.set(`prop:${part}.${id}.${part.slice(0, -1)}Id`, id)
        made.set(`prop:${part}.${id}.order`, `a${i}`)
      })
    }
    for (const cell of ["r1:c1", "r1:c2", "r2:c1", "r2:c2"]) made.set(`prop:cells.${cell}.text`, text(round))
  }
  children.push([made.get("sys:id") as string])
  if (depth < 2 && dice.below(4) === 0) for (let n = 1 + dice.below(2); n > 0; n--) block(round, made, depth + 1)
}

export function build(seed: number): Round {
  const dice = random(seed)
  const doc = new Y.Doc()
  doc.clientID = 1 + dice.below(1 << 30)
  const round: Round = { dice, doc, options: dice.below(2) ? RELATIVE : FULL, files: [], next: 0 }
  doc.transact(() => {
    ensureRoot(doc, "Plan")
    const page = ensurePageNote(doc)
    ensureSurface(doc)
    for (let n = 1 + dice.below(5); n > 0; n--) block(round, page, 0)
    const cards = Array.from({ length: dice.below(3) }, () => addNote(doc, "edgeless", "[900,0,498,92]"))
    for (const card of cards) for (let n = 1 + dice.below(2); n > 0; n--) block(round, card, 1)
    const surface = [...stored(doc).values()].find((one) => one.get("sys:flavour") === "affine:page")!
    const children = surface.get("sys:children") as Y.Array<string>
    for (const card of cards) if (!children.toArray().includes(card.get("sys:id") as string)) children.push([card.get("sys:id") as string])
    const elements = elementsOf(doc)!
    for (const card of cards) {
      const id = `w${round.next++}`
      const element = object({ type: "connector", id, index: "a0" })
      element.set("source", { id: page.get("sys:id") })
      element.set("target", { id: card.get("sys:id") })
      if (dice.below(2)) element.set("text", new Y.Text(words(round)))
      elements.set(id, element)
    }
    if (dice.below(4) === 0) elements.set("t1", object({ type: "text", id: "t1", xywh: "[0,0,9,9]", text: new Y.Text(words(round)) }))
  })
  return round
}

export { pick }
