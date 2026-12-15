import { useState } from "react"
import { ChevronRight, Link2, MessageSquare, Pencil } from "@/components/ui/icon"
import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { stripMarkdown } from "@/lib/strip-markdown"
import { CommentAuthor } from "../attribution"
import { formatRelativeTime } from "../util"
import { stripCommentMarkers, type ActivityItem, type ActivityRow, type GroupKind } from "./activity-feed"
import { FeedLine } from "./feed-line"
import { LegacyBlockedNote } from "./legacy-note"
import { RunCard } from "./runs"
import { SessionChip, sessionRefLabel, useSessionDirectory } from "./session-ref"
import { fieldWords, WhisperLine } from "./whisper"

/* The Activity feed's rows. A group of consecutive field changes, or comments,
 * is one row that expands to its items as flat rows in the same surface. */

export interface RowContext {
  byName: Map<string, Employee>
  isDark: boolean
}

/** The first line with words in it, its Markdown syntax removed; a code fence or a marker alone has none. */
function firstLine(body: string): string {
  for (const line of stripCommentMarkers(body).split("\n")) {
    const text = stripMarkdown(line)
    if (text) return text
  }
  return ""
}

/** A commenter's name as text only, for inside the group's button: a session
 *  author is otherwise drawn as a button of its own. */
function AuthorName({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const directory = useSessionDirectory()
  const sessionId = sessionIdFromActor(comment.author)
  if (sessionId) return <>{sessionRefLabel(sessionId, directory, byName)}</>
  return <CommentAuthor comment={comment} byName={byName} />
}

function CommentLine({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  return (
    <FeedLine icon={<MessageSquare size={12} aria-hidden />} at={comment.createdAt} testId={`feed-comment-${comment.id}`}>
      <span className="font-semibold text-[var(--text-secondary)]"><CommentAuthor comment={comment} byName={byName} /></span>
      {comment.parentCommentId ? " replied" : " commented"}
      <span className="block truncate">{firstLine(comment.body)}</span>
    </FeedLine>
  )
}

function LinkLine({ item, byName }: { item: Extract<ActivityItem, { kind: "link" }>; byName: Map<string, Employee> }) {
  const chip = <span className="ml-1.5 inline-flex max-w-full align-middle"><SessionChip sessionId={item.sessionId} byName={byName} /></span>
  if (item.event) return <WhisperLine event={item.event} byName={byName}>{chip}</WhisperLine>
  return (
    <FeedLine icon={<Link2 size={12} aria-hidden />} at={item.at} testId={`feed-link-${item.sessionId}`}>
      Session linked{chip}
    </FeedLine>
  )
}

function ItemRow({ item, byName, isDark }: RowContext & { item: ActivityItem }) {
  switch (item.kind) {
    case "field": return <WhisperLine event={item.event} byName={byName} />
    case "blocked-note": return <LegacyBlockedNote event={item.event} note={item.note} byName={byName} isDark={isDark} />
    case "link": return <LinkLine item={item} byName={byName} />
    case "comment": return <CommentLine comment={item.comment} byName={byName} />
    case "run": return <RunCard run={item.run} byName={byName} />
  }
}

/** The line under a group's count: the fields that changed, or who commented, each named once. */
function GroupSummary({ items, byName }: { items: ActivityItem[]; byName: Map<string, Employee> }) {
  const fields = items.flatMap((item) => (item.kind === "field" ? fieldWords(item.event) : []))
  if (fields.length > 0) return <>{[...new Set(fields)].join(", ")}</>
  const authors = new Map(items.flatMap((item) => (item.kind === "comment" ? [[item.comment.author, item.comment] as const] : [])))
  return (
    <>
      {[...authors.values()].map((comment, index) => (
        <span key={comment.author}>{index > 0 && ", "}<AuthorName comment={comment} byName={byName} /></span>
      ))}
    </>
  )
}

const GROUPS: Record<GroupKind, { noun: string; Icon: typeof Pencil }> = {
  field: { noun: "field changes", Icon: Pencil },
  comment: { noun: "comments", Icon: MessageSquare },
}

function GroupRow({ row, defaultOpen, byName, isDark }: RowContext & {
  row: Extract<ActivityRow, { kind: "group" }>
  defaultOpen: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const { noun, Icon } = GROUPS[row.group]
  return (
    <div data-testid={`feed-group-${row.id}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="focus-outline flex min-h-11 w-full items-start gap-2 rounded-[7px] py-[7px] text-left text-[12.5px] leading-[1.5] text-[var(--text-tertiary)] outline-none hover:bg-[var(--fill-tertiary)]"
      >
        <span className="mr-1.5 mt-[3px] grid w-4 flex-none place-items-center"><Icon size={12} aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 font-semibold text-[var(--text-secondary)]">
            {row.items.length} {noun}
            <ChevronRight size={12} aria-hidden className={`flex-none transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          </span>
          <span className="block break-words"><GroupSummary items={row.items} byName={byName} /></span>
        </span>
        <time dateTime={row.items[row.items.length - 1].at} className="flex-none">{formatRelativeTime(row.items[row.items.length - 1].at)}</time>
      </button>
      {open && (
        <div className="divide-y divide-[var(--separator)] border-y border-[var(--separator)] pl-6">
          {row.items.map((item) => <ItemRow key={item.id} item={item} byName={byName} isDark={isDark} />)}
        </div>
      )}
    </div>
  )
}

export function FeedRow({ row, openFields, byName, isDark }: RowContext & {
  row: ActivityRow
  /** Field groups load open: the History filter is a request to read the changes. */
  openFields: boolean
}) {
  if (row.kind === "item") return <ItemRow item={row.item} byName={byName} isDark={isDark} />
  return <GroupRow row={row} defaultOpen={openFields && row.group === "field"} byName={byName} isDark={isDark} />
}
