/**
 * The canvas block: one line for each card, arrow and piece of canvas text, in a fenced block at the end of a
 * note's Markdown. A card's name is its block's id, and a shape's its element's.
 */

import { createHash } from "node:crypto"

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
const WORDS = new RegExp(`^(card|text) (${NAME}):(?: (.*))?$`)
const ARROW = new RegExp(`^arrow (${NAME}) -> (${NAME})(?::(?: (.*))?)?$`)

const escapeLine = (text: string): string => text.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")

const unescapeLine = (line: string): string =>
  line.replace(/\\(\\|n)/g, (_, found) => (found === "n" ? "\n" : "\\"))

export function writeCanvas({ cards, texts, arrows }: CanvasBlock): string {
  const words = (kind: string, { name, text }: CardLine) => `${kind} ${name}:${text ? ` ${escapeLine(text)}` : ""}`
  const lines = [
    ...cards.map((card) => words("card", card)),
    ...texts.map((text) => words("text", text)),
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

const OPENING = /^(`{3,}|~{3,})canvas[ \t]*$/

/** The line that opens the block that ends the text, or -1. */
function opening(lines: string[]): number {
  const fence = /^(`{3,}|~{3,})[ \t]*$/.exec(lines.at(-1) ?? "")?.[1]
  if (!fence) return -1
  for (let i = lines.length - 2; i >= 0; i--) {
    const line = lines[i]
    const found = OPENING.exec(line)?.[1]
    if (found === fence) return i
    // Its own closing fence further up: the block that ends here is another one.
    if (line.trimEnd() === fence) return -1
  }
  return -1
}

/**
 * The page's Markdown and the canvas block that ends it. Without one, `canvas` is null: the canvas is left as it
 * is. A line that cannot be read refuses the whole text.
 */
export function splitCanvas(markdown: string): { page: string; canvas: CanvasBlock | null } {
  const all = markdown.replace(/\r\n?/g, "\n")
  const lines = all.replace(/\s+$/, "").split("\n")
  const start = opening(lines)
  if (start < 0) return { page: all, canvas: null }
  const canvas: CanvasBlock = { cards: [], texts: [], arrows: [] }
  lines.slice(start + 1, -1).forEach((line, i) => readLine(canvas, line, start + i + 2))
  return { page: lines.slice(0, start).join("\n").replace(/\n+$/, ""), canvas }
}
