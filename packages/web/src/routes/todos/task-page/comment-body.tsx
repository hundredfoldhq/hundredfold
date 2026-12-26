import { ChevronRight } from "@/components/ui/icon"
import type { Employee } from "@/lib/api"
import { AttachmentRefText } from "@/components/attachment-ref-preview"
import { MarkdownView } from "@/components/markdown-view"
import { splitAttachmentRefs } from "@/lib/attachment-ref"
import { humanTag, scanMentions } from "@/lib/mentions"
import { useHumanMentions } from "@/hooks/use-human-mentions"
import { stripCommentMarkers } from "./activity-feed"

export const COMMENT_COLLAPSE_THRESHOLD = 320

/** Whether a body is long enough to fold to a preview. */
export function isCollapsible(body: string): boolean {
  return body.length > COMMENT_COLLAPSE_THRESHOLD
}

/** A comment's Markdown, with its `@` tags drawn as chips: employees, and people as this viewer reads them. The people
 *  are looked up only for a comment that carries a person tag, so every other comment asks the directory nothing. */
function CommentMarkdown({ text, byName, isDark }: { text: string; byName: Map<string, Employee>; isDark: boolean }) {
  const hasPersonTag = scanMentions(text).some((token) => humanTag(token.name))
  return hasPersonTag
    ? <PersonTaggedMarkdown text={text} byName={byName} isDark={isDark} />
    : <MarkdownView content={text} isDark={isDark} density="compact" mentions employees={byName} sessionTags fileLinks underPageTitle />
}

function PersonTaggedMarkdown({ text, byName, isDark }: { text: string; byName: Map<string, Employee>; isDark: boolean }) {
  const humans = useHumanMentions()
  return <MarkdownView content={text} isDark={isDark} density="compact" mentions employees={byName} humans={humans} sessionTags fileLinks underPageTitle />
}

/** A comment's text: Markdown, folded to a three-line preview when long, with a toggle. A stored
 *  reason (`inlineRefs`) that carries attachment refs shows them in place instead of as Markdown, and
 *  folds by height, since a line clamp does not reach the flex row the refs sit in. Any token wraps, so a long unbroken string cannot push past the column. */
export function CommentBody({
  body,
  byName,
  isDark,
  expanded,
  onToggle,
  previewTestId,
  inlineRefs = false,
}: {
  body: string
  byName: Map<string, Employee>
  isDark: boolean
  expanded: boolean
  onToggle: () => void
  previewTestId?: string
  /** Show attachment refs in the text in place, as a stored reason carries them. */
  inlineRefs?: boolean
}) {
  const collapsible = isCollapsible(body)
  const text = stripCommentMarkers(body)
  const withRefs = inlineRefs && splitAttachmentRefs(text).some((segment) => segment.kind === "ref")
  const content = withRefs
    ? <div className="whitespace-pre-wrap"><AttachmentRefText text={text} /></div>
    : <CommentMarkdown text={text} byName={byName} isDark={isDark} />
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      {collapsible && !expanded ? (
        <div
          data-testid={previewTestId}
          className={`${withRefs ? "max-h-[4.5em] overflow-hidden" : "line-clamp-3"} text-[var(--text-tertiary)] [&_.hundredfold-markdown]:text-[var(--text-tertiary)] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0`}
        >
          {content}
        </div>
      ) : (
        content
      )}
      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="focus-outline mt-1 flex min-h-[34px] items-center gap-1.5 rounded-full px-2 text-[12px] font-semibold text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)]"
        >
          {expanded ? "Show less" : "Show more"}
          <ChevronRight size={11} aria-hidden className={`transition-transform duration-150 ${expanded ? "-rotate-90" : "rotate-90"}`} />
        </button>
      )}
    </div>
  )
}
