import { scanSessionTags } from "@hundredfold/gateway-events"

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

/** Where a text node begins in the document's source, when the parser says. */
interface Positioned {
  position?: { start?: { offset?: number } }
}

/** rehype plugin: rewrite each `~tag` in prose into a session-tag element, where the gateway would also read
 *  it as a tag. Markdown hands the walk text one node at a time (the text inside `_..._` starts at offset 0),
 *  which is not what the gateway reads, so a tag is judged in the document's own text, `source`, at the place
 *  the node says it came from. A tag that cannot be placed there stays text. It must run before the other mention plugins, which replace text nodes and so lose the positions it reads. Used as `[rehypeSessionTags, { source }]`. */
export function rehypeSessionTags({ source }: { source: string }) {
  const accepted = new Set(scanSessionTags(source).map((token) => token.start))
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
      rewritten.push(...splitText((child as HastText).value, (child as Positioned).position?.start?.offset, source, accepted))
    } else {
      splitChildren(child, source, accepted)
      rewritten.push(child)
    }
  }
  ;(node as { children: HastNode[] }).children = rewritten
}

/** Whether the tag at `start` in the node's text is the gateway's tag in the source too. */
function readAsTagBySource(prefix: string, start: number, offset: number | undefined, source: string, accepted: ReadonlySet<number>): boolean {
  if (offset === undefined) return false
  const at = offset + start
  return accepted.has(at) && source.slice(at, at + 1 + prefix.length).toLowerCase() === `~${prefix}`
}

function splitText(value: string, offset: number | undefined, source: string, accepted: ReadonlySet<number>): HastNode[] {
  const parts: HastNode[] = []
  let last = 0
  for (const token of scanSessionTags(value)) {
    if (!readAsTagBySource(token.prefix, token.start, offset, source, accepted)) continue
    if (token.start > last) parts.push({ type: "text", value: value.slice(last, token.start) })
    parts.push({ type: "element", tagName: SESSION_TAG_ELEMENT, properties: { prefix: token.prefix }, children: [] })
    last = token.end
  }
  if (parts.length === 0) return [{ type: "text", value }]
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) })
  return parts
}
