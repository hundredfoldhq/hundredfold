import ReactMarkdown, { type Options } from "react-markdown"
import { MarkdownView } from "@/components/markdown-view"
import { useIsDark } from "@/hooks/use-is-dark"

/**
 * A decision's agent-written text. A chunk of its own, so a chat or a board pays for the markdown renderer only once
 * it shows a decision. Raw HTML is never parsed into elements by either.
 */

export function ContextMarkdown({ text }: { text: string }) {
  const isDark = useIsDark()
  // As a Todo comment reads: `sessionTags` also keeps "~5 min or ~10" from striking through.
  return <MarkdownView content={text} isDark={isDark} density="compact" mentions sessionTags fileLinks />
}

// What an option's detail may not start or hold. It is drawn inside the option's button, so no links, images or
// blocks: each stays as the characters written, so nothing ("10. ", a URL) is lost.
const NOT_INLINE = [
  "autolink", "blockQuote", "codeFenced", "codeIndented", "definition", "headingAtx", "htmlFlow", "htmlText",
  "labelStartImage", "labelStartLink", "list", "setextUnderline", "thematicBreak",
]

function remarkInlineOnly(this: unknown) {
  const data = (this as { data: () => { micromarkExtensions?: unknown[] } }).data()
  ;(data.micromarkExtensions ??= []).push({ disable: { null: NOT_INLINE } })
}

const INLINE: Options["components"] = {
  p: ({ children }) => <>{children}</>,
  strong: ({ children }) => <strong className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{children}</strong>,
  code: ({ children }) => <code className="rounded bg-[var(--fill-secondary)] px-1 font-[family-name:var(--font-code)] text-[0.92em]">{children}</code>,
}

export function DetailMarkdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={[remarkInlineOnly]} components={INLINE}>{text}</ReactMarkdown>
}
