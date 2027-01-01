/**
 * The canvas block: one line for each card, arrow and piece of canvas text, in a fenced block at the end of a
 * note's Markdown. A card's name is its block's id, and a shape's its element's. Cards and texts are written in the
 * order a reader comes to them on the canvas, which `line` says, and the arrows after them.
 */

import { createHash } from "node:crypto"
import { codeBlocks } from "./parse.js"

export interface CardLine {
  name: string
  text: string
  line: number
}

export interface ArrowLine {
  from: string
  to: string
  label: string
  line: number
}

export interface CanvasBlock {
  cards: CardLine[]
  texts: CardLine[]
  arrows: ArrowLine[]
}

/** The name the page has in an arrow. */
export const PAGE = "page"

/**
 * The name a card or a shape goes by: its id, or, for one the lines cannot hold (an editor may make any string an
 * id), a stand-in made from it, so that it is the same every time.
 */
export const nameOf = (id: string): string =>
  id !== PAGE && PLAIN_NAME.test(id) ? id : `x${createHash("sha256").update(id).digest("hex").slice(0, 16)}`

/** A save refused because of one line of the canvas block. Nothing was changed. */
export class CanvasLineError extends Error {
  constructor(
    readonly line: number,
    reason: string,
  ) {
    super(`line ${line} of the note: ${reason}`)
    this.name = "CanvasLineError"
  }
}

const NAME = "[A-Za-z0-9_-]+"
const PLAIN_NAME = new RegExp(`^${NAME}$`)
const WORDS = new RegExp(`^\\s*(card|text)\\s+(${NAME})\\s*:(?: ([\\s\\S]*))?$`)
const ARROW = new RegExp(`^\\s*arrow\\s+(${NAME})\\s*->\\s*(${NAME})\\s*(?::(?: ([\\s\\S]*?))?)?\\s*$`)

const escapeLine = (text: string): string =>
  text.replace(/\\/g, "\\\\").replace(/\r\n?|\n/g, "\\n").replaceAll("\0", "\uFFFD")

const unescapeLine = (line: string): string =>
  line.replace(/\\(\\|n)/g, (_, found) => (found === "n" ? "\n" : "\\"))

export function writeCanvas({ cards, texts, arrows }: CanvasBlock): string {
  const words = (kind: string) => ({ name, text, line }: CardLine) =>
    ({ line, written: `${kind} ${name}:${text ? ` ${escapeLine(text)}` : ""}` })
  const placed = [...cards.map(words("card")), ...texts.map(words("text"))].sort((a, b) => a.line - b.line)
  const lines = [
    ...placed.map(({ written }) => written),
    ...arrows.map(({ from, to, label }) => `arrow ${from} -> ${to}${label ? `: ${escapeLine(label)}` : ""}`),
  ]
  const longest = Math.max(2, ...lines.flatMap((line) => (line.match(/`+/g) ?? []).map((run) => run.length)))
  const fence = "`".repeat(longest + 1)
  return [`${fence}canvas`, ...lines, fence].join("\n")
}

function readLine(into: CanvasBlock, line: string, number: number): void {
  if (line.trim() === "") return
  const words = WORDS.exec(line)
  if (words) {
    const list = words[1] === "card" ? into.cards : into.texts
    if (words[2] === PAGE) throw new CanvasLineError(number, `"${PAGE}" is the page itself`)
    if ([...into.cards, ...into.texts].some((other) => other.name === words[2])) {
      throw new CanvasLineError(number, `the name "${words[2]}" is used twice`)
    }
    list.push({ name: words[2], text: unescapeLine(words[3] ?? ""), line: number })
    return
  }
  const arrow = ARROW.exec(line)
  if (!arrow) throw new CanvasLineError(number, "not a card, a text or an arrow")
  into.arrows.push({ from: arrow[1], to: arrow[2], label: unescapeLine(arrow[3] ?? ""), line: number })
}

const FENCE = /^ {0,3}(`{3,}|~{3,})([\s\S]*)$/

interface Fenced {
  /** The lines of its opening and closing fences. */
  from: number
  to: number
  info: string
}

/** The fenced blocks that are inside nothing else. */
function fenced(lines: string[]): Fenced[] {
  const out: Fenced[] = []
  let open: { from: number; fence: string; info: string } | null = null
  lines.forEach((line, i) => {
    const found = FENCE.exec(line)
    if (!found) return
    const [, fence, rest] = found
    if (!open) open = { from: i, fence, info: rest.trim() }
    else if (fence[0] === open.fence[0] && fence.length >= open.fence.length && rest.trim() === "") {
      out.push({ from: open.from, to: i, info: open.info })
      open = null
    }
  })
  // An indented fence is most often a list item's, which is inside something. Only reading the Markdown tells.
  const indented = ({ from, info }: Fenced): boolean => info === "canvas" && lines[from].startsWith(" ")
  if (!out.some(indented)) return out
  const alone = new Set(codeBlocks(lines.join("\n"), "canvas").filter((one) => one.alone).map((one) => one.line - 1))
  return out.filter((block) => !indented(block) || alone.has(block.from))
}

/**
 * The canvas block is the one that ends the text. When the note had one, and the text holds just one but goes on
 * after it, that is it too: a writer who added a section at the end has not asked for the cards to become code.
 */
function canvasFence(lines: string[], hadCanvas: boolean): Fenced | undefined {
  const all = fenced(lines).filter((block) => block.info === "canvas")
  const last = all.at(-1)
  if (last && last.to === lines.length - 1) return last
  return hadCanvas && all.length === 1 ? last : undefined
}

/** Whether any line of it is one a canvas block has. One bad line among them does not make the rest code. */
const readsAsCanvas = (lines: string[]): boolean => lines.some((line) => WORDS.test(line) || ARROW.test(line))

const linesOf = (markdown: string): string[] => markdown.replace(/\r\n?/g, "\n").replace(/\s+$/, "").split("\n")

const inside = (lines: string[], { from, to }: Fenced): string => lines.slice(from + 1, to).join("\n")

const ONE_BLOCK = "a note has one canvas block, at the end of its text; to show one as code, put a longer fence around it"

/**
 * Refuses a second canvas block, by its line: it would be kept as code on the page, and what only it listed would be
 * taken for removed. Code in that language that the page already held (`wasPage`) stays code, and so does what is
 * followed by an empty block, which is how a text says that it means code.
 */
export function assertOneCanvas(markdown: string, wasPage: string, hadCanvas: boolean): void {
  const lines = linesOf(markdown)
  const block = canvasFence(lines, hadCanvas)
  if (block && inside(lines, block).trim() === "") return
  const others = fenced(lines).filter((one) => one.info === "canvas" && one.from !== block?.from
    && readsAsCanvas(lines.slice(one.from + 1, one.to)))
  if (!others.length) return
  const held = new Set(codeBlocks(wasPage, "canvas").map((one) => one.code))
  // With no canvas and no block at the end, a block is code, but not two of them.
  const second = others.filter((one) => !held.has(inside(lines, one)))[block || hadCanvas ? 0 : 1]
  if (second) throw new CanvasLineError(second.from + 1, ONE_BLOCK)
}

/**
 * The page's Markdown and the canvas block. Without one, `canvas` is null: the canvas is left as it is. A line that
 * cannot be read refuses the whole text.
 */
export function splitCanvas(markdown: string, hadCanvas = false): { page: string; canvas: CanvasBlock | null } {
  const all = markdown.replace(/\r\n?/g, "\n")
  const lines = linesOf(all)
  const found = canvasFence(lines, hadCanvas)
  if (!found) return { page: all, canvas: null }
  const canvas: CanvasBlock = { cards: [], texts: [], arrows: [] }
  lines.slice(found.from + 1, found.to).forEach((line, i) => readLine(canvas, line, found.from + i + 2))
  const page = [...lines.slice(0, found.from), ...lines.slice(found.to + 1)].join("\n")
  return { page: page.replace(/\n+$/, ""), canvas }
}
