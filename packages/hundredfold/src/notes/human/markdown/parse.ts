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
import { inline, type Source, written } from "./parse-inline.js"
import { type Block, type Delta, type ListType, plain } from "./types.js"

/** Stands for no words where Markdown needs some: an empty task, or an empty item before its first paragraph. */
export const NOTHING = "\u200B"

export interface ParseOptions {
  /** Whether an address is one this note's own picture or file was given. */
  isNoteFile?: (address: string) => boolean
}

interface Context extends Source, ParseOptions {
  /** The reference definitions something points at. */
  used: Set<string>
}

const FRONT_MATTER = /^---\n(?=[A-Za-z0-9_-]+:(?: |\n))[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/

const lineOf = (node: RootContent): number => node.position!.start.line

const kept = (context: Context, node: RootContent, language: string | null = null): Block => ({
  kind: "code",
  code: written(context, node),
  language,
  line: lineOf(node),
  children: [],
})

const words = (delta: Delta): Delta => (plain(delta) === NOTHING ? [] : delta)

/** A picture the note can show: one on the internet, or one of its own. */
function picture(context: Context, node: PhrasingContent): Block | null {
  const target = node.type === "image" ? node : node.type === "imageReference" ? context.definitions.get(node.identifier) : null
  if (!target || (target.title ?? "") !== "") return null
  if (!isRemotePicture(target.url) && !context.isNoteFile?.(target.url)) return null
  const caption = (node as { alt?: string | null }).alt ?? ""
  return { kind: "image", address: target.url, caption, line: node.position!.start.line, children: [] }
}

/** A paragraph that is nothing but pictures, one to a line or side by side, or null. */
function pictures(context: Context, node: Paragraph): Block[] | null {
  const blocks: Block[] = []
  for (const child of node.children) {
    if ((child.type === "text" && child.value.trim() === "") || child.type === "break") continue
    const found = picture(context, child)
    if (!found) return null
    blocks.push(found)
  }
  return blocks.length ? blocks : null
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

function table(context: Context, node: Table): Block {
  const rows = node.children.map((row) => row.children.map((cell) => inline(context, cell.children)))
  return { kind: "table", rows, line: lineOf(node), children: [] }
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
  // Used ones live on in their links. One with a title, or that nothing points at, would be lost.
  definition: (context, node) => (context.used.has(node.identifier) && !node.title ? [] : [kept(context, node)]),
}

/** Anything with no reader has no rich form. */
function block(context: Context, node: RootContent): Block[] {
  const reader = READERS[node.type] as Reader<typeof node.type> | undefined
  return reader ? reader(context, node) : [kept(context, node)]
}

function references(node: Root | RootContent | PhrasingContent, into: Set<string>): Set<string> {
  if (node.type === "linkReference" || node.type === "imageReference") into.add(node.identifier)
  if ("children" in node) for (const child of node.children as RootContent[]) references(child, into)
  return into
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
  const definitions = new Map(
    root.children.flatMap((node) => (node.type === "definition" ? [[node.identifier, node] as const] : [])),
  )
  const context: Context = { markdown: front.rest, definitions, used: references(root, new Set()), ...options }
  return [...front.block, ...root.children.flatMap((node) => block(context, node))]
}
