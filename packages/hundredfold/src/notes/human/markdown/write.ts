/** Note blocks as Markdown, with the block each line belongs to. */
import { destination, type InlineOptions, writeInline, writeTitle } from "./write-inline.js"
import { appNamed, NOTHING } from "./parse.js"
import { type Block, type Delta, plain } from "./types.js"
import { appLine } from "../../../shared/gateway-events.js"

interface Line {
  text: string
  /** The block that starts here. */
  id?: string
}

export interface Written {
  markdown: string
  /** The block that starts on each line, by line number from 1. */
  owners: Record<number, string>
}

const PLACEHOLDER = `&#x${NOTHING.charCodeAt(0).toString(16).toUpperCase()};`

/** A block that says nothing and cannot be written: an empty line, a table with no cells, a picture with no source. */
function silent(block: Block): boolean {
  if (block.kind === "paragraph") return block.type === "text" && plain(block.text).trim() === ""
  if (block.kind === "table") return !block.rows[0]?.length
  return (block.kind === "image" || block.kind === "file") && !block.address
}

/**
 * Blocks as Markdown can nest them. Only a list item and a quote hold others, so what is indented under anything
 * else is written after it, at its level.
 */
function writable(blocks: Block[]): Block[] {
  return blocks.flatMap((block) => {
    const holds = !silent(block) && (block.kind === "list" || isQuote(block))
    const children = writable(block.children)
    if (silent(block)) return children
    // A table stands only directly in a note, so one found under an item or a quote is written after it.
    const under = holds ? children.filter((child) => child.kind !== "table") : []
    const after = holds ? children.filter((child) => child.kind === "table") : children
    return [{ ...block, children: under }, ...after]
  })
}

const indent = (lines: Line[], prefix: string): Line[] =>
  lines.map((line) => ({ ...line, text: line.text ? prefix + line.text : prefix.trimEnd() }))

const owned = (texts: string[], id: string | undefined): Line[] =>
  texts.map((text, i) => ({ text, ...(i === 0 && { id }) }))

const isQuote = (block: Block): boolean => block.kind === "paragraph" && block.type === "quote"

/** Whether two blocks in a row are items of one list, written with no blank line between. */
function sameList(before: Block, after: Block): boolean {
  if (before.kind !== "list" || after.kind !== "list") return false
  return (before.type === "numbered") === (after.type === "numbered")
}

/** A first child that would be read as the holder's own words. */
const readsAsWords = (block: Block | undefined): boolean => block?.kind === "paragraph" && block.type === "text"

function quote(block: Block & { kind: "paragraph" }, files: InlineOptions): Line[] {
  let own = writeInline(block.text, files)
  if (!own && readsAsWords(block.children[0])) own = PLACEHOLDER
  const head = owned(own.split("\n"), block.id)
  // A quote with no words of its own has one empty line before what it holds.
  const rest = numbered(block.children).flatMap(({ block: child, number }, i) => [
    ...(own || i > 0 ? [{ text: "" }] : []),
    ...writeBlock(child, files, number),
  ])
  return indent([...head, ...rest], "> ").map((line) => (line.text ? line : { ...line, text: ">" }))
}

function marker(block: Block & { kind: "list" }, number: number): string {
  if (block.type === "numbered") return `${number}. `
  return block.type === "todo" ? `- [${block.checked ? "x" : " "}] ` : "- "
}

function item(block: Block & { kind: "list" }, files: InlineOptions, number: number): Line[] {
  const mark = marker(block, number)
  const width = block.type === "todo" ? 2 : mark.length
  let own = writeInline(block.text, files)
  // A box typed as words would make a task of an item that is none.
  if (block.type !== "todo") own = own.replace(/^\[(?=[ xX]\](\s|$))/, "\\[")
  // A task needs words to be one, and words under an empty item would be taken for its own.
  if (!own && (block.type === "todo" || readsAsWords(block.children[0]))) own = PLACEHOLDER
  const [first, ...more] = own.split("\n")
  const head = [{ text: (mark + first).trimEnd(), id: block.id }, ...indent(more.map((text) => ({ text })), " ".repeat(width))]
  const rest = numbered(block.children).flatMap(({ block: child, number }, i) => {
    // The line above is words, a picture or the like, unless it is an item with nothing under it.
    const before = block.children[i - 1]
    const afterWords = before ? !(before.kind === "list" && !before.children.length) : own !== ""
    const tight = child.kind === "list" && (!afterWords || followsWords(child, files, number))
    const gap = tight || (!own && i === 0) ? [] : [{ text: "" }]
    return [...gap, ...writeBlock(child, files, number)]
  })
  return [...head, ...indent(rest, " ".repeat(width))]
}

/**
 * Whether a list that starts with this item can follow words with no blank line between. An empty item and a number
 * other than 1 cannot: a lone `-` would make a heading of the words, and the rest would be read as more of them.
 */
const followsWords = (block: Block, files: InlineOptions, number: number): boolean =>
  block.kind === "list" && (block.type === "todo" || (writeInline(block.text, files) !== "" && (block.type !== "numbered" || number === 1)))

/** Each block with the number it shows, if it is a numbered item: its own, or one more than the item before. */
function numbered(blocks: Block[]): { block: Block; number: number }[] {
  let number = 0
  return blocks.map((block) => {
    const counted = block.kind === "list" && block.type === "numbered"
    number = counted ? (block.order ?? number + 1) : 0
    return { block, number }
  })
}

function code(block: Block & { kind: "code" }): Line[] {
  const lines = block.code === "" ? [] : block.code.split(/\r\n|\r|\n/)
  const said = (block.language ?? "").replace(/[\r\n]+/g, " ").trim()
  // Somebody's own code that would be read back as a custom app.
  const info = said === "app" && appNamed(lines.join("\n")) ? "app code" : said
  const tick = info.includes("`") ? "~" : "`"
  const runs = block.code.match(new RegExp(`^ {0,3}${tick}{3,}`, "gm")) ?? []
  const fence = tick.repeat(Math.max(3, ...runs.map((run) => run.trim().length + 1)))
  return owned([fence + info, ...lines, fence], block.id)
}

function row(cells: Delta[], files: InlineOptions): string {
  return `| ${cells.map((cell) => writeInline(cell, { ...files, oneLine: true, table: true })).join(" | ")} |`
}

function table(block: Block & { kind: "table" }, files: InlineOptions): Line[] {
  const [head, ...rest] = block.rows
  const rows = rest.map((cells) => row(cells, files))
  return owned([row(head, files), `| ${head.map(() => "---").join(" | ")} |`, ...rows], block.id)
}

function paragraph(block: Block & { kind: "paragraph" }, files: InlineOptions): Line[] {
  if (block.type === "quote") return quote(block, files)
  if (block.type === "text") return owned(writeInline(block.text, files).split("\n"), block.id)
  // A closing run of # would be taken as the heading's own.
  const text = writeInline(block.text, { ...files, oneLine: true }).replace(/(^|\s)(#+)$/, "$1\\$2")
  return owned([`${"#".repeat(Number(block.type[1]))} ${text}`.trimEnd()], block.id)
}

/** A file is written as a picture is, so that a link is never taken for one: the address says which it is. */
function pictured(block: Block & { kind: "image" | "file" }): Line[] {
  const title = block.kind === "image" ? block.caption : block.name
  return owned([`![${writeTitle(title)}](${destination(block.address)})`], block.id)
}

function writeBlock(block: Block, files: InlineOptions, number = 0): Line[] {
  switch (block.kind) {
    case "paragraph":
      return paragraph(block, files)
    case "list":
      return item(block, files, number)
    case "code":
      return code(block)
    case "table":
      return table(block, files)
    case "divider":
      return owned(["---"], block.id)
    case "app":
      return owned(["```app", appLine(block), "```"], block.id)
    case "image":
    case "file":
      return pictured(block)
  }
}

/** `files` says which addresses are the note's own, so that links to them are written as links. */
export function write(blocks: Block[], files: InlineOptions = {}): Written {
  const all: Line[] = []
  numbered(writable(blocks)).forEach(({ block, number }, i, list) => {
    if (i > 0 && !sameList(list[i - 1].block, block)) all.push({ text: "" })
    all.push(...writeBlock(block, files, number))
  })
  const owners: Record<number, string> = {}
  all.forEach((line, i) => {
    if (line.id) owners[i + 1] = line.id
  })
  // A null character is read back as this, so it is written as it.
  return { markdown: all.map((line) => line.text).join("\n").replaceAll("\0", "\uFFFD"), owners }
}
