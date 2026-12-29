import ReactMarkdown, { type Options } from "react-markdown"
import { MarkdownView } from "@/components/markdown-view"
import { useIsDark } from "@/hooks/use-is-dark"

/**
 * A decision's agent-written text. A chunk of its own, so a chat or a board pays for the markdown renderer only once
 * it shows a decision. Raw HTML is never parsed into elements by either.
 */

/** Leaves the named micromark constructs unread, so they stay as the characters written. */
function remarkWithout(this: unknown, constructs: string[]) {
  const data = (this as { data: () => { micromarkExtensions?: unknown[] } }).data()
  ;(data.micromarkExtensions ??= []).push({ disable: { null: constructs } })
}

interface TextNode { type: string; value?: string; url?: string; alt?: string | null; children?: TextNode[] }

const textOf = (node: TextNode): string => node.value ?? (node.children ?? []).map(textOf).join("")

/** An image would be fetched from wherever it points as soon as the card is seen, so it becomes a link, or just its
 *  words where it already sits in one. A link with no words shows its address: it would be invisible otherwise. */
function linkImages(node: TextNode, inLink = false) {
  const isLink = node.type === "link"
  node.children = node.children?.map((child) => {
    if (child.type !== "image") {
      if (child.children) linkImages(child, inLink || isLink)
      return child
    }
    const words = { type: "text", value: child.alt?.trim() || child.url || "" }
    return inLink || isLink ? words : { type: "link", url: child.url, children: [words] }
  })
  if (isLink && !textOf(node).trim()) node.children = [{ type: "text", value: node.url ?? "" }]
}

const remarkLinkImages = () => (tree: unknown) => linkImages(tree as TextNode)

// A definition draws nothing, so "[Risk]: irreversible" would vanish from what is being decided.
const NOT_IN_CONTEXT = ["definition", "gfmFootnoteDefinition"]

// A detail is drawn inside the option's button, so it holds no links, images or blocks.
const NOT_IN_DETAIL = [
  "autolink", "blockQuote", "codeFenced", "codeIndented", "definition", "headingAtx", "htmlFlow", "htmlText",
  "labelStartImage", "labelStartLink", "list", "setextUnderline", "thematicBreak",
]

export function ContextMarkdown({ text }: { text: string }) {
  const isDark = useIsDark()
  // As a Todo comment reads: `sessionTags` also keeps "~5 min or ~10" from striking through.
  return <MarkdownView content={text} isDark={isDark} density="compact" mentions sessionTags fileLinks extraRemarkPlugins={[[remarkWithout, NOT_IN_CONTEXT], remarkLinkImages]} underPageTitle />
}

const INLINE: Options["components"] = {
  p: ({ children }) => <>{children}</>,
  strong: ({ children }) => <strong className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{children}</strong>,
  code: ({ children }) => <code className="rounded bg-[var(--fill-secondary)] px-1 font-[family-name:var(--font-code)] text-[0.92em]">{children}</code>,
}

export function DetailMarkdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[[remarkWithout, NOT_IN_DETAIL]]} components={INLINE}>{text}</ReactMarkdown>
}
