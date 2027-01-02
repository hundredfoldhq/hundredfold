/**
 * Formatted text as Markdown that reads back as the same words. It escapes only what it must, checks the result by
 * reading it, and escapes everything when the light touch was not enough.
 */
import type { PhrasingContent } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { mathFromMarkdown } from "mdast-util-math"
import { gfm } from "micromark-extension-gfm"
import { math } from "micromark-extension-math"
import { isNoteChip, linkAddress, NOTE_MARK } from "./addresses.js"
import { inline } from "./parse-inline.js"
import { type Delta, type Marks, plain, tidy } from "./types.js"

export interface InlineOptions {
  /** A heading and a table cell are one line. */
  oneLine?: boolean
  table?: boolean
  /** Whether an address is one of the note's own files, which a link may have. */
  isNoteFile?: (address: string) => boolean
}

type Escape = (text: string, all: string) => string

const URL_LIKE = /((?:https?:\/\/|www\.)[^\s<]+)/

/**
 * A tag, maths, a picture or a footnote's mark is read back as the characters it is, so none of them is escaped.
 * The check below catches the few places where one of them would not be.
 */
const light: Escape = (text, all) => {
  const links = /\]\[|\]:|(?<!!\[[^\]]*)\]\(/.test(all)
  const escaped = (part: string): string =>
    part
      .replace(/[\\`*]/g, "\\$&")
      .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
      .replace(/~(?=~)|(?<=~)~/g, "\\~")
      .replace(/&(?=#?\w+;)/g, "\\&")
      .replace(links ? /[[\]]/g : /(?!)/g, "\\$&")
  // An address in a sentence becomes a link by itself, and a backslash inside one would be part of it.
  return text.split(URL_LIKE).map((part, i) => (i % 2 ? part : escaped(part))).join("")
}

const heavy: Escape = (text) => text.replace(/[!-/:-@[-`{-~]/g, "\\$&")

/** What would start a block if it began a line. */
const LINE_START = /^([#>+\-=|]|```|~~~|___|\d{1,9}(?=[.)](?:\s|$)))/

const startOfLine = (line: string): string =>
  line.replace(LINE_START, (found) => (/^\d/.test(found) ? `${found}\\` : `\\${found}`))

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = "`".repeat(longest + 1)
  const pad = /^[ `]|[ `]$/.test(text) && text.trim() !== "" ? " " : ""
  return `${fence}${pad}${text}${pad}${fence}`
}

export function destination(address: string): string {
  if (!/[\s()<>\p{Cc}]/u.test(address)) return address
  return `<${address.replace(/[<>\p{Cc}\u2028\u2029]/gu, (c) => encodeURIComponent(c))}>`
}

const WRAPS = ["link", "bold", "italic", "strike"] as const
const FENCES = { bold: "**", italic: "*", strike: "~~" }

/** Wraps a stretch in one mark, leaving the spaces round it outside, where Markdown needs them. */
function wrapped(key: (typeof WRAPS)[number], value: Marks[keyof Marks], inner: string): string {
  if (key === "link") return `[${inner}](${destination(String(value))})`
  const [, lead, core, tail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!
  return core ? `${lead}${FENCES[key]}${core}${FENCES[key]}${tail}` : inner
}

/** A stretch of links that show their note's title, as Markdown, or null where it is none. */
function chipsFor(stretch: Delta, link: Marks[keyof Marks]): string | null {
  const words = plain(stretch)
  if (typeof link !== "string" || !isNoteChip(words, link)) return null
  // Each space is a link of its own: two of them side by side are two.
  return `[](${destination(link)} "${NOTE_MARK}")`.repeat(words.length)
}

function marked(delta: Delta, depth: number, all: string, escape: Escape): string {
  const key = WRAPS[depth]
  if (!key) {
    return delta.map((run) => (run.attributes?.code ? codeSpan(run.insert) : escape(run.insert, all))).join("")
  }
  let out = ""
  let from = 0
  while (from < delta.length) {
    const value = delta[from].attributes?.[key]
    let to = from + 1
    while (to < delta.length && delta[to].attributes?.[key] === value) to++
    const stretch = delta.slice(from, to)
    const chips = key === "link" ? chipsFor(stretch, value) : null
    if (chips !== null) out += chips
    else {
      const inner = marked(stretch, depth + 1, all, escape)
      out += value ? wrapped(key, value, inner) : inner
    }
    from = to
  }
  return out
}

/** The runs with each newline in a run of its own unmarked, so that no mark is opened on one line and left open. */
const codeOnOneLine = (delta: Delta): Delta =>
  tidy(delta.flatMap((run) => (run.attributes?.code && /[\r\n]/.test(run.insert)
    ? run.insert.split(/([\r\n])/).map((insert) => ({ insert, ...(!/^[\r\n]$/.test(insert) && { attributes: run.attributes }) }))
    : [run])))

/** Real line breaks where both sides have words; elsewhere the character written out, which no block start can hide. */
function lines(text: string, options: InlineOptions): string {
  const parts = text.split("\n")
  if (options.oneLine) return parts.join("&#10;")
  return parts.reduce((out, part, i) => {
    if (i === 0) return part
    const soft = parts[i - 1].trim() !== "" && part.trim() !== ""
    // Space before a continuation line is dropped when read, and would hide what it starts with from the check.
    return soft ? `${out}\n${startOfLine(part.replace(/^[ \t]+/, ""))}` : `${out}&#10;${part}`
  }, "")
}

function attempt(delta: Delta, escape: Escape, options: InlineOptions): string {
  const text = lines(marked(delta, 0, plain(delta), escape), options)
  // Space at either end of a block is dropped when read, so it is not written: a save finds its way by the words.
  // A bare carriage return would end the line, and every line after it would be taken for another block's.
  const kept = startOfLine(text.trim()).replace(/\r/g, "&#13;")
  return options.table ? kept.replace(/(?<!\\)\|/g, "\\|") : kept
}

const loose = (text: string): string => text.split("\n").map((line) => line.trim()).join("\n").trim()

/** Whether the written text, read on its own, is one paragraph with the same words. */
function reads(markdown: string, delta: Delta, { oneLine, isNoteFile }: InlineOptions): boolean {
  const root = fromMarkdown(markdown, {
    extensions: [gfm({ singleTilde: false }), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  const [first] = root.children
  if (root.children.length !== 1 || first.type !== "paragraph") return false
  // A block of nothing but pictures is read as pictures, not as their characters. Headings and cells are not.
  const shown = (node: PhrasingContent): boolean =>
    node.type === "image" || node.type === "break" || (node.type === "text" && !node.value.trim())
  if (!oneLine && first.children.some((node) => node.type === "image") && first.children.every(shown)) return false
  const source = { markdown, isNoteFile, definitions: new Map(), consumed: new Set<never>(), quoted: new Set<never>() }
  return loose(plain(inline(source, first.children))) === loose(plain(delta))
}

interface Checked {
  found: boolean
  /** The addresses the check asked about, and whether each was one of the note's files. */
  files: [address: string, isFile: boolean][]
}

/**
 * Checks already made. A save answers with the whole note, nearly all of it written as it was when the note was read, and
 * reading each formatted line again takes longer than anything else a save does.
 */
const checked = new Map<string, Checked>()
/** In characters of all that is kept, so that long lines take no more of the helper's memory than short ones. */
const MOST_KEPT = 4_000_000
let kept = 0

/** The oldest go first: a note is written from top to bottom each time, so what is kept is the ends of the last ones. */
function keep(key: string, result: Checked): void {
  kept += key.length - (checked.delete(key) ? key.length : 0)
  checked.set(key, result)
  for (const oldest of checked.keys()) {
    if (kept <= MOST_KEPT) return
    checked.delete(oldest)
    kept -= oldest.length
  }
}

/** As `reads`, asked once for the same text, while the note has the same of the files it links to. */
function readsAsBefore(markdown: string, delta: Delta, { oneLine, isNoteFile }: InlineOptions): boolean {
  const key = JSON.stringify([markdown, delta, oneLine === true])
  const known = checked.get(key)
  if (known?.files.every(([address, isFile]) => (isNoteFile?.(address) ?? false) === isFile)) return known.found
  const files: Checked["files"] = []
  const asking = (address: string): boolean => {
    const isFile = isNoteFile?.(address) ?? false
    files.push([address, isFile])
    return isFile
  }
  const found = reads(markdown, delta, { oneLine, isNoteFile: asking })
  keep(key, { found, files })
  return found
}

/** Text of these alone needs no checking. */
const SIMPLE = /^\p{L}[\p{L}\p{M}\p{N} ,;'"?!()]*[\p{L}\p{M}\p{N}.?!]?$/u

/** The runs without the links that would not be read back as links, each of which keeps its words and other marks. */
const writableLinks = (delta: Delta, { isNoteFile }: InlineOptions): Delta =>
  delta.map((run) => {
    const { link, ...others } = run.attributes ?? {}
    if (!link || isNoteFile?.(link) || linkAddress(link) !== null) return run
    return { insert: run.insert, ...(Object.keys(others).length && { attributes: others }) }
  })

export function writeInline(note: Delta, options: InlineOptions = {}): string {
  const delta = writableLinks(note, options)
  const text = plain(delta)
  if (!text) return ""
  if (SIMPLE.test(text) && delta.every((run) => !run.attributes)) return text
  const inCode = codeOnOneLine(delta)
  const first = attempt(inCode, light, options)
  // In a table the pipes are the row's, so a cell is checked without them.
  const check = (markdown: string): boolean =>
    readsAsBefore(options.table ? markdown.replace(/\\\|/g, "|") : markdown, delta, options)
  if (check(first)) return first
  const second = attempt(inCode, heavy, options)
  return check(second) ? second : attempt([{ insert: text }], heavy, options)
}

/** What a reader takes for the words of a picture written with `alt` between its brackets. */
function altOf(alt: string): string | null {
  const root = fromMarkdown(`![${alt}](x)`, {
    extensions: [gfm({ singleTilde: false }), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
  const [first] = root.children
  const image = first?.type === "paragraph" ? first.children[0] : undefined
  return image?.type === "image" ? (image.alt ?? "") : null
}

/** A picture's caption or a file's name as the words of its line, escaped no more than it takes to read it back. */
export function writeTitle(title: string): string {
  const written = (text: string): string => text.replace(/\n/g, "&#10;").replace(/\r/g, "&#13;")
  const light = written(title.replace(/[\\[\]]/g, "\\$&"))
  return altOf(light) === title ? light : written(title.replace(/[!-/:-@[-`{-~]/g, "\\$&"))
}
