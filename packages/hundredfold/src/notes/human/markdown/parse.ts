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
import { isRemotePicture } from "./addresses.js"
import { characters, type Definition, inline, type Source } from "./parse-inline.js"
import { type Block, type Delta, type ListType, plain } from "./types.js"

/** Stands for no words where Markdown needs some: an empty task, or an empty item before its first paragraph. */
export const NOTHING = "\u200B"

export interface ParseOptions {
  /** Whether an address is one this note's own picture or file was given. */
  isNoteFile?: (address: string) => boolean
  /** Whether it is one of the note's attached files. */
  isAttachment?: (address: string) => boolean
  /** Whether a line that is only a link to one is that file. Without this, such a line is words. */
  isFileLine?: (link: FileLink) => boolean
}

export interface FileLink {
  /** Where the link stands in the Markdown, both from 1. */
  line: number
  at: number
  address: string
  name: string
}

interface Context extends Source, ParseOptions {
  /** The blocks that hold definitions, to be left out again where their links carry the address. */
  defined: Map<Block, Definition>
}

const FRONT_MATTER = /^---\n(?=[A-Za-z0-9_-]+:(?: |\n))[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/

const lineOf = (node: RootContent): number => node.position!.start.line

const kept = (context: Context, node: RootContent, language: string | null = null): Block => ({
  kind: "code",
  code: characters(context, node),
  language,
  line: lineOf(node),
  children: [],
})

const words = (delta: Delta): Delta => (plain(delta) === NOTHING ? [] : delta)

/** Where an image points, written in place or by reference. */
function imageTarget(context: Context, node: PhrasingContent): Definition | null {
  if (node.type === "image") return node
  return node.type === "imageReference" ? (context.definitions.get(node.identifier) ?? null) : null
}

/** A picture the note can show: one on the internet, or one of its own. */
function picture(context: Context, node: PhrasingContent): Block | null {
  const target = imageTarget(context, node)
  if (!target || (target.title ?? "") !== "") return null
  if (!isRemotePicture(target.url) && !context.isNoteFile?.(target.url)) return null
  const caption = (node as { alt?: string | null }).alt ?? ""
  if (node.type === "imageReference") context.consumed.add(target)
  return { kind: "image", address: target.url, caption, line: node.position!.start.line, children: [] }
}

/** A link to one of the note's own attached files, which may or may not stand for the file. */
function fileLink(context: Context, node: PhrasingContent): FileLink | null {
  if (node.type !== "link" || node.title || !context.isAttachment?.(node.url)) return null
  const { line, column: at } = node.position!.start
  return { line, at, address: node.url, name: plain(inline(context, node.children)) }
}

const blank = (child: PhrasingContent): boolean => (child.type === "text" && child.value.trim() === "") || child.type === "break"

/**
 * A paragraph that is nothing but pictures and, where `files` may stand, files, one to a line or side by side, or
 * null.
 */
function pictures(context: Context, node: Paragraph, files = true): Block[] | null {
  const found = node.children
    .filter((child) => !blank(child))
    .map((child) => picture(context, child) ?? (files ? fileLink(context, child) : null))
  // A line is asked about only when the whole paragraph could be read this way.
  if (!found.length || !found.every((one) => one !== null && ("kind" in one || context.isFileLine?.(one)))) return null
  return found.map((one) =>
    "kind" in one! ? one : { kind: "file", address: one!.address, name: one!.name, line: one!.line, children: [] },
  )
}

function paragraph(context: Context, node: Paragraph, type: "text" | "quote"): Block[] {
  const found = pictures(context, node)
  if (found) return found
  return [{ kind: "paragraph", type, text: words(inline(context, node.children)), line: lineOf(node), children: [] }]
}

const holdsTable = (node: RootContent): boolean =>
  node.type === "table" || ("children" in node && (node.children as RootContent[]).some(holdsTable))

/** A quote is a paragraph for each paragraph in it. Anything else in it belongs to the paragraph before. */
function quote(context: Context, node: Blockquote): Block[] {
  if (holdsTable(node)) return [kept(context, node)]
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
  if (holdsTable(node)) return kept(context, node)
  const [first, ...rest] = node.children
  // An item's first line is never a file: one under an item with no words has a placeholder above it.
  const own = first?.type === "paragraph" && !pictures(context, first, false) ? first : null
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
  code: (_context, node) => {
    const language = [node.lang, node.meta].filter(Boolean).join(" ") || null
    return [{ kind: "code", code: node.value, language, line: lineOf(node), children: [] }]
  },
  thematicBreak: (_context, node) => [{ kind: "divider", line: lineOf(node), children: [] }],
  table: (context, node) => [table(context, node)],
  html: (context, node) => [kept(context, node, "html")],
  definition: (context, node) => {
    const block = kept(context, node)
    context.defined.set(block, node)
    return [block]
  },
}

/** Anything with no reader has no rich form. */
function block(context: Context, node: RootContent): Block[] {
  const reader = READERS[node.type] as Reader<typeof node.type> | undefined
  return reader ? reader(context, node) : [kept(context, node)]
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
    return carried ? [] : [{ ...block, children: needed(context, block.children) }]
  })
}

function tree(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfm({ singleTilde: false }), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  })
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
  const blocks = root.children.flatMap((node) => block(context, node))
  return [...front.block, ...needed(context, blocks)]
}
