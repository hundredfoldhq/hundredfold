import { Fragment, type ReactNode } from "react"
import { cn } from "@/lib/utils"

const IN_A_WORD_BEFORE = /[\p{L}\p{N}\p{M}]$/u
const IN_A_WORD_AFTER = /^[\p{L}\p{N}\p{M}]/u

/**
 * `reason.snippet` is gateway-made text with the hits wrapped in `<mark>`, and
 * everything around them is whatever an operator typed into a Todo. So it is
 * split into nodes rather than handed to innerHTML: a mark tag becomes an
 * element, and any other markup stays exactly what it is — text.
 */
export function MatchSnippet({ snippet }: { snippet: string }) {
  const parts: { text: string; marked: boolean }[] = []
  let marked = false
  for (const text of snippet.split(/(<mark>|<\/mark>)/)) {
    if (text === "<mark>") marked = true
    else if (text === "</mark>") marked = false
    else if (text) parts.push({ text, marked })
  }
  const nodes: ReactNode[] = parts.map((part, index) => {
    if (!part.marked) return <Fragment key={index}>{part.text}</Fragment>
    // A side of a mark inside a word has no room beside it, so that the word is not split.
    const begins = IN_A_WORD_BEFORE.test(parts[index - 1]?.text ?? "") && IN_A_WORD_AFTER.test(part.text)
    const ends = IN_A_WORD_BEFORE.test(part.text) && IN_A_WORD_AFTER.test(parts[index + 1]?.text ?? "")
    return (
      <mark key={index} className={cn("bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]", !begins && "rounded-l pl-0.5", !ends && "rounded-r pr-0.5")}>
        {part.text}
      </mark>
    )
  })
  return <>{nodes}</>
}
