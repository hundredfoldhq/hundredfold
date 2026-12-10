import { scanTildeIds, sessionTagsInBody } from "@hundredfold/gateway-events"

/* Turning `~1f6a1e8b` in a comment into a chip is a rewrite of the tree react-markdown builds, like the
 * `@name` and Todo-id ones beside it: only text nodes are split, never inside code, a fenced block or a
 * link. The token rule is the gateway's, from the shared package, so the page never offers a chip for a
 * tag the gateway would not read. Whether the prefix names a session is the chip's business: it falls back
 * to the plain text when it names none. A single `~x~` must not reach here as strikethrough, which is why
 * the renderer turns `singleTilde` off where this plugin runs. */

interface HastText {
  type: "text"
  value: string
}

interface HastElement {
  type: "element"
  tagName: string
  properties: Record<string, unknown>
  children: HastNode[]
}

type HastNode = HastText | HastElement | { type: string; children?: HastNode[] }

/** The element the split emits. MarkdownView maps it to the chip. */
export const SESSION_TAG_ELEMENT = "session-tag"

const ALREADY_SPOKEN_FOR = new Set(["code", "pre", "a"])

/** Where a text node sits in the document's source, when the parser says. */
interface Positioned {
  position?: { start?: { offset?: number }; end?: { offset?: number } }
}

/** rehype plugin: rewrite each `~tag` in prose into a session-tag element exactly where the gateway reads a tag.
 *  The gateway reads the raw body (`sessionTagsInBody`, code skipped its own way); markdown hands the walk text one
 *  node at a time and decoded (the text inside `_..._` starts at offset 0; a quote's `> ` and an escape's `\` are
 *  gone). So the set of tags is decided once, on `source`, by the gateway's own function, and each node's tag-shaped
 *  text is lined up with the tag-shaped text of the source span it came from, first with first. That pairing is
 *  exact when the counts match: decoding never removes a `~` or a hex digit from a node's span, it can only add
 *  one (a character reference such as `&#126;`), and then the counts differ and the node keeps its text.
 *  So the page never chips a tag the gateway would not deliver. The other way round, a tag the gateway reads where
 *  markdown shows code, a link, an image or raw HTML (an indented block, a code span across lines) stays text.
 *  It must run before the other mention plugins, which replace text nodes and so lose the positions it reads.
 *  Used as `[rehypeSessionTags, { source }]`. */
export function rehypeSessionTags({ source }: { source: string }) {
  const accepted = new Set(sessionTagsInBody(source).map((token) => token.start))
  return (tree: HastNode): void => {
    splitChildren(tree, source, accepted)
  }
}

function splitChildren(node: HastNode, source: string, accepted: ReadonlySet<number>): void {
  if (node.type === "element" && ALREADY_SPOKEN_FOR.has((node as HastElement).tagName)) return
  const children = (node as { children?: HastNode[] }).children
  if (!children) return

  const rewritten: HastNode[] = []
  for (const child of children) {
    if (child.type === "text") {
      rewritten.push(...splitText((child as HastText).value, child as Positioned, source, accepted))
    } else {
      splitChildren(child, source, accepted)
      rewritten.push(child)
    }
  }
  ;(node as { children: HastNode[] }).children = rewritten
}

/** The tag-shaped text of a node that the gateway reads as a tag in the source, by position in the node's text. */
function tagsOfNode(value: string, node: Positioned, source: string, accepted: ReadonlySet<number>): Array<{ prefix: string; start: number; end: number }> {
  const from = node.position?.start?.offset
  const to = node.position?.end?.offset
  if (from === undefined || to === undefined) return []
  const shapes = scanTildeIds(value)
  const origin = scanTildeIds(source.slice(from, to))
  if (shapes.length === 0 || shapes.length !== origin.length) return []
  return shapes.filter((_, index) => accepted.has(from + origin[index].start))
}

function splitText(value: string, node: Positioned, source: string, accepted: ReadonlySet<number>): HastNode[] {
  const parts: HastNode[] = []
  let last = 0
  for (const token of tagsOfNode(value, node, source, accepted)) {
    if (token.start > last) parts.push({ type: "text", value: value.slice(last, token.start) })
    parts.push({ type: "element", tagName: SESSION_TAG_ELEMENT, properties: { prefix: token.prefix }, children: [] })
    last = token.end
  }
  if (parts.length === 0) return [{ type: "text", value }]
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) })
  return parts
}
