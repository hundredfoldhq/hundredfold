/**
 * Markdown as note blocks. Every row of the table in the agents' notes contract is here. Whatever the editor has
 * no rich form for, or cannot hold where it is, is kept as it was written, in a code block.
 */
import type { Blockquote, List, ListItem, Paragraph, PhrasingContent, Root, RootContent, Table } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { mathFromMarkdown } from "mdast-util-math"
import { gfm } from "micromark-extension-gfm"
import { math } from "micromark-extension-math"
import { type AppPlace, readAppLine } from "../../../shared/gateway-events.js"
import { isRemotePicture, linkAddress } from "./addresses.js"
import type { Difference } from "./differences.js"
import { characters, type Definition, inline, type Source } from "./parse-inline.js"
import { type Block, type Delta, type ListType, plain } from "./types.js"

/** Stands for no words where Markdown needs some: an empty task, or an empty item before its first paragraph. */
export const NOTHING = "\u200B"

export interface ParseOptions {
  /** Whether an address is one of the note's own pictures or files, which a link may have. */
  isNoteFile?: (address: string) => boolean
  /** Whether it is one of the note's pictures. */
  isPicture?: (address: string) => boolean
  /** Whether it is one of the note's attached files, which is written as a picture is. */
  isAttachment?: (address: string) => boolean
  /** Told of whatever has no rich form here, or will not look as its Markdown did. */
  differs?: (what: Difference) => void
  /** Why a picture's address, which nothing above takes, is not one the note can show. */
  whyNotTaken?: (address: string) => Difference | undefined
}

interface Context extends Source, ParseOptions {
  /** The blocks that hold definitions, to be left out again where their links carry the address. */
  defined: Map<Block, Definition>
}

const FRONT_MATTER = /^---\n(?=[A-Za-z0-9_-]+:(?: |\n))[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/

const lineOf = (node: RootContent): number => node.position!.start.line

function kept(context: Context, node: RootContent, language: string | null = null, why?: Difference): Block {
  if (why) context.differs?.(why)
  return { kind: "code", code: characters(context, node), language, line: lineOf(node), children: [] }
}

const words = (delta: Delta): Delta => (plain(delta) === NOTHING ? [] : delta)

/** The app a fenced block's words name: one line, written as an app's is. */
export const appNamed = (code: string): AppPlace | null => (code.includes("\n") ? null : readAppLine(code))

/** A fenced block as the block it is: a custom app, or code in its language. */
function fencedBlock(language: string | null, code: string, line: number): Block {
  const app = appNamed(code)
  if (app && language === "app") return { kind: "app", ...app, line, children: [] }
  // Somebody's code in a language called `app` that would read as one is written as `app code`.
  return { kind: "code", code, language: app && language === "app code" ? "app" : language, line, children: [] }
}

/** Where an image points, written in place or by reference. */
function imageTarget(context: Context, node: PhrasingContent): Definition | null {
  if (node.type === "image") return node
  return node.type === "imageReference" ? (context.definitions.get(node.identifier) ?? null) : null
}

/** What a picture's line with this address is, or nothing where it stays words. */
function shownAs(context: Context, url: string): "file" | "image" | null {
  if (context.isAttachment?.(url)) return "file"
  // An attached file's address without its mark is not a picture from the internet.
  const fromInternet = isRemotePicture(url) && !context.isNoteFile?.(url)
  return context.isPicture?.(url) || fromInternet ? "image" : null
}

/** A picture the note can show, one on the internet or one of its own, or one of its attached files. */
function picture(context: Context, node: PhrasingContent): Block | null {
  const target = imageTarget(context, node)
  if (!target || (target.title ?? "") !== "") return null
  const kind = shownAs(context, target.url)
  if (!kind) return null
  const caption = (node as { alt?: string | null }).alt ?? ""
  if (node.type === "imageReference") context.consumed.add(target)
  const at = { address: target.url, line: node.position!.start.line, children: [] }
  return kind === "file" ? { kind, name: caption, ...at } : { kind, caption, ...at }
}

const blank = (child: PhrasingContent): boolean => (child.type === "text" && child.value.trim() === "") || child.type === "break"

/** A paragraph that is nothing but pictures and files, one to a line or side by side, or null. */
function pictures(context: Context, node: Paragraph): Block[] | null {
  const found = node.children.filter((child) => !blank(child)).map((child) => picture(context, child))
  if (!found.length || !found.every((one) => one !== null)) return null
  const fromInternet = (one: Block): boolean => one.kind === "image" && isRemotePicture(one.address) && !context.isNoteFile?.(one.address)
  if ((found as Block[]).some(fromInternet)) context.differs?.("pictureInternet")
  return found as Block[]
}

function paragraph(context: Context, node: Paragraph, type: "text" | "quote"): Block[] {
  const found = pictures(context, node)
  if (found) return found
  return [{ kind: "paragraph", type, text: words(inline(context, node.children)), line: lineOf(node), children: [] }]
}

/** What a node that stays characters within a sentence is said to be. */
function asCharacters(context: Context, node: PhrasingContent): Difference {
  const target = imageTarget(context, node)
  if (target) {
    // One that a note could show is here only because it does not stand alone, or has a title.
    if (shownAs(context, target.url)) return "pictureWithin"
    return context.whyNotTaken?.(target.url) ?? (linkAddress(target.url) === null ? "picturePath" : "pictureWithin")
  }
  const named: Partial<Record<PhrasingContent["type"], Difference>> =
    { html: "tag", footnoteReference: "footnote", inlineMath: "maths", link: "link", linkReference: "link" }
  return named[node.type] ?? "other"
}

const holdsTable = (node: RootContent): boolean =>
  node.type === "table" || ("children" in node && (node.children as RootContent[]).some(holdsTable))

/** A quote is a paragraph for each paragraph in it. Anything else in it belongs to the paragraph before. */
function quote(context: Context, node: Blockquote): Block[] {
  if (holdsTable(node)) return [kept(context, node, null, "tableInside")]
  const out: Block[] = []
  const open = (line: number): Block => {
    const block: Block = { kind: "paragraph", type: "quote", text: [], line, children: [] }
    out.push(block)
    return block
  }
  for (const child of node.children) {
    if (child.type === "paragraph" && !pictures(context, child)) out.push(...paragraph(context, child, "quote"))
    else (out.at(-1) ?? open(lineOf(node))).children.push(...block(context, child))
  }
  if (out.length === 0) open(lineOf(node))
  return out
}

const listType = (list: List, node: ListItem): ListType => {
  if (typeof node.checked === "boolean") return "todo"
  return list.ordered === true ? "numbered" : "bulleted"
}

function item(context: Context, list: List, node: ListItem, index: number): Block {
  if (holdsTable(node)) return kept(context, node, null, "tableInside")
  const [first, ...rest] = node.children
  const own = first?.type === "paragraph" && !pictures(context, first) ? first : null
  const type = listType(list, node)
  return {
    kind: "list",
    type,
    text: own ? words(inline(context, own.children)) : [],
    checked: node.checked === true,
    order: type === "numbered" ? (list.start ?? 1) + index : null,
    line: lineOf(node),
    children: (own ? rest : node.children).flatMap((child) => block(context, child)),
  }
}

/** A row longer than the header, often by a pipe nobody escaped, widens the table: none of it is dropped. */
function table(context: Context, node: Table): Block {
  const rows = node.children.map((row) => row.children.map((cell) => inline({ ...context, cell: true }, cell.children)))
  const width = Math.max(...rows.map((row) => row.length))
  const full = rows.map((row) => [...row, ...Array.from({ length: width - row.length }, () => [])])
  return { kind: "table", rows: full, line: lineOf(node), children: [] }
}

type Reader<T extends RootContent["type"]> = (context: Context, node: Extract<RootContent, { type: T }>) => Block[]

const READERS: { [T in RootContent["type"]]?: Reader<T> } = {
  paragraph: (context, node) => paragraph(context, node, "text"),
  heading: (context, node) => {
    const type = `h${node.depth}` as const
    return [{ kind: "paragraph", type, text: words(inline(context, node.children)), line: lineOf(node), children: [] }]
  },
  blockquote: quote,
  list: (context, node) => node.children.map((child, index) => item(context, node, child, index)),
  code: (_context, node) => [fencedBlock([node.lang, node.meta].filter(Boolean).join(" ") || null, node.value, lineOf(node))],
  thematicBreak: (_context, node) => [{ kind: "divider", line: lineOf(node), children: [] }],
  table: (context, node) => [table(context, node)],
  html: (context, node) => [kept(context, node, "html", "html")],
  definition: (context, node) => {
    const block = kept(context, node)
    context.defined.set(block, node)
    return [block]
  },
}

/** Anything with no reader has no rich form. */
function block(context: Context, node: RootContent): Block[] {
  const reader = READERS[node.type] as Reader<typeof node.type> | undefined
  if (reader) return reader(context, node)
  const why: Partial<Record<string, Difference>> = { math: "maths", footnoteDefinition: "footnote" }
  return [kept(context, node, null, why[node.type] ?? "other")]
}

/** Every definition counts for the whole text, wherever it stands, and of two of one name the first. */
function definitionsIn(node: Root | RootContent, into: Map<string, Definition>): Map<string, Definition> {
  if (node.type === "definition" && !into.has(node.identifier)) into.set(node.identifier, node)
  if ("children" in node) for (const child of node.children as RootContent[]) definitionsIn(child, into)
  return into
}

/**
 * A definition lives on in the links and pictures that use it. One with a title, one nothing uses, or one that
 * something still names in its characters would be lost without its own words.
 */
function needed(context: Context, blocks: Block[]): Block[] {
  return blocks.flatMap((block) => {
    const definition = context.defined.get(block)
    const carried = definition && context.consumed.has(definition) && !context.quoted.has(definition) && !definition.title
    if (carried) return []
    if (definition) context.differs?.("definition")
    return [{ ...block, children: needed(context, block.children) }]
  })
}

function tree(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfm({ singleTilde: false }), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
}

export interface CodeBlock {
  /** The lines it starts and ends on. */
  line: number
  end: number
  code: string
  /** Whether it is inside nothing else: no list and no quote. */
  alone: boolean
}

/** Nothing inside a line, and no HTML or maths, which left open would take everything after it: only where blocks are. */
const BLOCKS_ONLY = {
  disable: {
    null: ["htmlFlow", "htmlText", "attention", "autolink", "characterEscape", "characterReference", "codeText",
      "hardBreakEscape", "labelStartImage", "labelStartLink", "labelEnd"],
  },
}

/** The code blocks the Markdown holds in one language. */
export function codeBlocks(markdown: string, language: string): CodeBlock[] {
  const found: CodeBlock[] = []
  const walk = (node: Root | RootContent, alone: boolean): void => {
    if (node.type === "code" && node.lang === language && !node.meta) {
      found.push({ line: lineOf(node), end: node.position!.end.line, code: node.value, alone })
    }
    if ("children" in node) for (const child of node.children) walk(child as RootContent, node.type === "root")
  }
  // Front matter is set aside as `parse` sets it aside, so that nothing written in it opens a block.
  const { rest } = frontMatter(markdown.replace(/\r\n?/g, "\n"))
  walk(fromMarkdown(rest, { extensions: [BLOCKS_ONLY] }), false)
  return found
}

/** A heading's Markdown as the words it shows, which is what a title is. */
export function plainWords(line: string): string {
  const words = (node: { value?: string; alt?: string | null; children?: unknown[] }): string =>
    node.value ?? node.alt ?? (node.children ?? []).map((child) => words(child as Parameters<typeof words>[0])).join("")
  return words(tree(`# ${line}`)).trim() || line
}

/** Front matter is data about a file. It is kept as it was written. */
function frontMatter(markdown: string): { block: Block[]; rest: string } {
  const found = FRONT_MATTER.exec(markdown)
  if (!found) return { block: [], rest: markdown }
  const code = found[0].replace(/\n$/, "")
  const lines = found[0].split("\n").length - 1
  const block: Block = { kind: "code", code, language: "yaml", line: 1, children: [] }
  return { block: [block], rest: "\n".repeat(lines) + markdown.slice(found[0].length) }
}

export function parse(markdown: string, options: ParseOptions = {}): Block[] {
  const front = frontMatter(markdown.replace(/\r\n?/g, "\n"))
  const root = tree(front.rest)
  const context: Context = {
    markdown: front.rest,
    definitions: definitionsIn(root, new Map()),
    consumed: new Set(),
    quoted: new Set(),
    defined: new Map(),
    ...options,
  }
  if (options.differs) context.asWritten = (node) => options.differs!(asCharacters(context, node))
  if (front.block.length) options.differs?.("frontMatter")
  const blocks = root.children.flatMap((node) => block(context, node))
  return [...front.block, ...needed(context, blocks)]
}
