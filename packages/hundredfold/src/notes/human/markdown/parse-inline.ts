/** A sentence's Markdown as formatted text. Whatever has no rich form stays as the characters that were written. */
import type { PhrasingContent, RootContent } from "mdast"
import { linkAddress, NOTE_MARK, personNoteAt } from "./addresses.js"
import { type Delta, type Marks, tidy } from "./types.js"

export interface Definition {
  url: string
  title?: string | null
}

export interface Source {
  markdown: string
  /** In a table's cell a `\\|` is a pipe before anything else reads it. */
  cell?: boolean
  /** Whether an address is one this note's own picture or file was given, which a link may then have. */
  isNoteFile?: (address: string) => boolean
  /** Where each reference definition points, by its identifier. */
  definitions: Map<string, Definition>
  /** The definitions that live on in a link or a picture, and those something still points at in its characters. */
  consumed: Set<Definition>
  quoted: Set<Definition>
}

/** A node's own characters. A continuation line inside a quote or a list item loses the container's prefix. */
export function written(source: Source, node: RootContent | PhrasingContent): string {
  const { start, end } = node.position!
  const [first, ...rest] = source.markdown.slice(start.offset, end.offset).split("\n")
  const prefix = start.column - 1
  const own = [first, ...rest.map((line) => line.slice(/^[ \t>]*/.exec(line.slice(0, prefix))![0].length))].join("\n")
  return source.cell ? own.replaceAll("\\|", "|") : own
}

/** Notes what the characters of `node` point at, so that the definitions they need are kept beside them. */
export function quote(source: Source, node: RootContent | PhrasingContent): void {
  if (node.type === "linkReference" || node.type === "imageReference") {
    const found = source.definitions.get(node.identifier)
    if (found) source.quoted.add(found)
  }
  if ("children" in node) for (const child of node.children as RootContent[]) quote(source, child)
}

/** A node kept as the characters it was written as. */
export function characters(source: Source, node: RootContent | PhrasingContent): string {
  quote(source, node)
  return written(source, node)
}

const run = (insert: string, marks: Marks): Delta => [
  Object.keys(marks).length ? { insert, attributes: marks } : { insert },
]

/**
 * A bare address written in a cell takes the backslash of the pipe after it for its own. One made a link of after
 * reading has no place in the source, and its backslashes are real.
 */
function unpiped(source: Source, node: PhrasingContent, delta: Delta): Delta {
  if (!source.cell || !node.position) return delta
  const plainPipe = (text: string): string => text.replaceAll("\\|", "|")
  return delta.map(({ insert, attributes }) =>
    attributes?.link?.includes("\\|")
      ? { insert: plainPipe(insert), attributes: { ...attributes, link: plainPipe(attributes.link) } }
      : { insert, ...(attributes && { attributes }) },
  )
}

/** The address of a link that shows its note's title, which what is written between its brackets does not change. */
function chipAddress(target: Definition | undefined, empty: boolean): string | null {
  if (!target || !(target.title === NOTE_MARK || (!target.title && empty))) return null
  const address = linkAddress(target.url)
  return address !== null && personNoteAt(address) !== undefined ? address : null
}

/** A reference's definition lives on in the link made of it. */
function consume(source: Source, node: PhrasingContent, target: Definition): void {
  if (node.type === "linkReference") source.consumed.add(target)
}

/**
 * A link that would lose words as a link (a title, or no words to carry the address) or lead somewhere the editor
 * does not allow stays as written.
 */
function link(source: Source, node: PhrasingContent, marks: Marks): Delta {
  if (node.type !== "link" && node.type !== "linkReference") return []
  const target = node.type === "link" ? node : source.definitions.get(node.identifier)
  const own = (url: string): string | null => (source.isNoteFile?.(url) ? url : linkAddress(url))
  const chip = chipAddress(target, node.children.length === 0)
  if (chip !== null) {
    consume(source, node, target!)
    return run(" ", { ...marks, link: chip })
  }
  const address = target && !target.title ? own(target.url) : null
  const linked = address === null ? [] : inline(source, node.children, { ...marks, link: address })
  if (linked.length) {
    consume(source, node, target!)
    return unpiped(source, node, linked)
  }
  // A bare address the reader made a link of by itself has no place of its own: its words are all there is of it.
  return node.position ? run(characters(source, node), marks) : inline(source, node.children, marks)
}

const WRAPPERS = { strong: "bold", emphasis: "italic", delete: "strike" } as const

function one(source: Source, node: PhrasingContent, marks: Marks): Delta {
  switch (node.type) {
    case "text":
      return run(node.value, marks)
    case "inlineCode":
      return run(node.value, { ...marks, code: true })
    case "strong":
    case "emphasis":
    case "delete":
      return inline(source, node.children, { ...marks, [WRAPPERS[node.type]]: true })
    case "break":
      return run("\n", marks)
    case "link":
    case "linkReference":
      return link(source, node, marks)
    default:
      // A picture inside a sentence, a footnote's mark, maths, a tag: the same characters, where they were.
      return run(characters(source, node), marks)
  }
}

export function inline(source: Source, nodes: PhrasingContent[], marks: Marks = {}): Delta {
  return tidy(nodes.flatMap((node) => one(source, node, marks)))
}
