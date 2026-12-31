/** A sentence's Markdown as formatted text. Whatever has no rich form stays as the characters that were written. */
import type { PhrasingContent, RootContent } from "mdast"
import { linkAddress } from "./addresses.js"
import { type Delta, type Marks, tidy } from "./types.js"

export interface Source {
  markdown: string
  /** Where each reference definition points, by its identifier. */
  definitions: Map<string, { url: string; title?: string | null }>
}

/** A node's own characters. A continuation line inside a quote or a list item loses the container's prefix. */
export function written(source: Source, node: RootContent | PhrasingContent): string {
  const { start, end } = node.position!
  const [first, ...rest] = source.markdown.slice(start.offset, end.offset).split("\n")
  const prefix = start.column - 1
  return [first, ...rest.map((line) => line.slice(/^[ \t>]*/.exec(line.slice(0, prefix))![0].length))].join("\n")
}

const run = (insert: string, marks: Marks): Delta => [
  Object.keys(marks).length ? { insert, attributes: marks } : { insert },
]

/** A link that would lose words as a link (a title) or lead somewhere the editor does not allow stays as written. */
function link(source: Source, node: PhrasingContent, marks: Marks): Delta {
  if (node.type !== "link" && node.type !== "linkReference") return []
  const target = node.type === "link" ? node : source.definitions.get(node.identifier)
  const address = target && !target.title ? linkAddress(target.url) : null
  return address === null ? run(written(source, node), marks) : inline(source, node.children, { ...marks, link: address })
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
      return run(written(source, node), marks)
  }
}

export function inline(source: Source, nodes: PhrasingContent[], marks: Marks = {}): Delta {
  return tidy(nodes.flatMap((node) => one(source, node, marks)))
}
