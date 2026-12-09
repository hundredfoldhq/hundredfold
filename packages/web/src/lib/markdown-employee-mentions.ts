import { humanTag, scanMentions } from "@/lib/mentions"

/* Turning `@build-lead` in a comment into a chip is a rewrite of the tree
 * react-markdown builds, like the Todo-id one beside it: only text nodes are
 * split, and never inside code, a fenced block or a link. Only a name the
 * `isRoster` predicate accepts becomes a chip; anything else stays text, so the
 * page never highlights a mention that will not wake anyone. */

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
export const EMPLOYEE_MENTION_TAG = "employee-mention"

/** The element a person tag (`@operator`, `@usr_…`) becomes. */
export const PERSON_MENTION_TAG = "person-mention"

/** Which kind of chip a tag is: `employee` for a roster name (which wins), `person` for a
 *  human tag the page can name, null when it stays text. */
export type MentionKind = (name: string) => "employee" | "person" | null

const ALREADY_SPOKEN_FOR = new Set(["code", "pre", "a"])

/** rehype plugin: rewrite each `@name` in prose that names a roster employee.
 *  Used as `[rehypeEmployeeMentions, { isRoster }]`. */
export function rehypeEmployeeMentions({ isRoster, isPerson }: { isRoster: (name: string) => boolean; isPerson?: (name: string) => boolean }) {
  const kind: MentionKind = (name) => (isRoster(name) ? "employee" : humanTag(name) && isPerson?.(name) ? "person" : null)
  return (tree: HastNode): void => {
    splitChildren(tree, kind)
  }
}

function splitChildren(node: HastNode, kind: MentionKind): void {
  if (node.type === "element" && ALREADY_SPOKEN_FOR.has((node as HastElement).tagName)) return
  const children = (node as { children?: HastNode[] }).children
  if (!children) return

  const rewritten: HastNode[] = []
  for (const child of children) {
    if (child.type === "text") {
      rewritten.push(...splitText((child as HastText).value, kind))
    } else {
      splitChildren(child, kind)
      rewritten.push(child)
    }
  }
  ;(node as { children: HastNode[] }).children = rewritten
}

function splitText(value: string, kind: MentionKind): HastNode[] {
  const parts: HastNode[] = []
  let last = 0
  for (const token of scanMentions(value)) {
    const chip = kind(token.name)
    if (!chip) continue
    if (token.start > last) parts.push({ type: "text", value: value.slice(last, token.start) })
    parts.push({ type: "element", tagName: chip === "employee" ? EMPLOYEE_MENTION_TAG : PERSON_MENTION_TAG, properties: { name: token.name }, children: [] })
    last = token.end
  }
  if (parts.length === 0) return [{ type: "text", value }]
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) })
  return parts
}
