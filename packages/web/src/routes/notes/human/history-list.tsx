// The rows of a note's history. A change says who, what and when, and opens to what can be done about it; a saved
// version is looked at before anything is done with it.
import { useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { ChevronRight } from "@/components/ui/icon"
import { api } from "@/lib/api"
import type { NoteChange } from "./api"
import { timeOf, who, whatWasDone, type HistoryDay, type Words } from "./history-words"
import { outcomeLine, type Outcome } from "./undo-changes"
import type { HistoryActions } from "./use-history-actions"

const PICTURE = 24
const ROW = "flex min-h-11 w-full items-center gap-2.5 rounded-[var(--radius-md)] border-0 bg-transparent px-2 py-1.5 text-left text-[length:var(--text-footnote)] text-[var(--text-primary)]"
const PRESSED = `${ROW} cursor-pointer hover:bg-[var(--fill-quaternary)]`
const QUIET = "m-0 text-[var(--text-secondary)]"
// A long history is laid out only where it is looked at.
const ROW_BOX = "list-none [contain-intrinsic-size:auto_44px] [content-visibility:auto]"

export interface HistoryListProps {
  days: HistoryDay[]
  changes: readonly NoteChange[]
  words: Words
  canEdit: boolean
  actions: HistoryActions
  /** The versions this reader may look at. */
  versions: ReadonlyMap<string, string>
  onView(version: { id: string; at: string }): void
}

/** The chat an agent made the change from, for whoever may open it. */
function Chat({ id }: { id: string }) {
  const chat = useQuery({ queryKey: ["sessions", id, "name"], queryFn: () => api.getSession(id, { messages: false }), retry: false })
  const title = (chat.data as { title?: string | null } | undefined)?.title
  return (
    <Link to={sessionPath(id)} className="min-w-0 truncate text-[var(--accent)] underline">
      {title ? `From the chat “${title}”` : "From this chat"}
    </Link>
  )
}

function Before({ version, versions, onView }: { version: string | null } & Pick<HistoryListProps, "versions" | "onView">) {
  const at = version === null ? undefined : versions.get(version)
  if (version === null || !at) return null
  return <Button variant="ghost" size="sm" className="-ml-2" onClick={() => onView({ id: version, at })}>View the note from before it</Button>
}

const said = (outcome: Outcome): string => [outcomeLine(outcome), outcome.stopped?.why, ...outcome.notes].filter(Boolean).join(" ")

/** Why there is nothing to press, where that is worth saying. */
function whyNot(change: NoteChange): string | undefined {
  if (change.undoneBy !== null) return "This was taken back."
  if (!change.undoable && change.kind !== "made") return "Part of this change was not recorded, so it cannot be taken back."
  return undefined
}

const mayUndo = (change: NoteChange, canEdit: boolean): boolean => canEdit && !whyNot(change) && change.kind !== "made"

/** What came of asking, or why there is nothing to ask, with the version that is the way back where there is one. */
function Answered({ change, ...list }: { change: NoteChange } & HistoryListProps) {
  const outcome = list.actions.outcomes[change.id]
  if (outcome) {
    return (
      <>
        <p className={QUIET}>{said(outcome)}</p>
        {outcome.stopped?.version && <Before version={outcome.stopped.version} {...list} />}
      </>
    )
  }
  const why = whyNot(change)
  if (!why) return null
  return (
    <>
      <p className={QUIET}>{why}</p>
      {change.undoneBy === null && <Before version={change.version} {...list} />}
    </>
  )
}

function Acts({ change, ...list }: { change: NoteChange } & HistoryListProps) {
  // Refused with a version to go back to, it is not asked again.
  const refused = !!list.actions.outcomes[change.id]?.stopped?.version
  return (
    <div className="flex flex-col items-start gap-1.5 pb-2 pl-[42px] pr-2 text-[length:var(--text-footnote)]">
      {change.sessionId && <Chat id={change.sessionId} />}
      <Answered change={change} {...list} />
      {mayUndo(change, list.canEdit) && !refused && (
        <Button variant="secondary" size="sm" disabled={list.actions.busy} onClick={() => void list.actions.undo(change.id)}>
          {change.kind === "restore" ? "Take back the restore" : "Undo this change"}
        </Button>
      )}
    </div>
  )
}

function Picture({ change }: { change: NoteChange }) {
  if (!change.agent) return <HumanAvatar name={change.by} size={PICTURE} round />
  return <EmployeeAvatar name={change.by} size={PICTURE} fontSize={15} />
}

function Said({ change, ...list }: { change: NoteChange } & HistoryListProps) {
  const taken = change.undoneBy !== null
  return (
    <>
      <span aria-hidden className="flex shrink-0"><Picture change={change} /></span>
      <span className="min-w-0 flex-1 break-words">
        <span className={taken ? "text-[var(--text-tertiary)] line-through" : undefined}>
          <span className="font-[var(--weight-semibold)]">{who(change, list.words)}</span> {whatWasDone(change, list.changes, list.words)}
        </span>
        {taken && <span className="sr-only">, taken back</span>}
      </span>
      <time dateTime={change.startedAt} className="shrink-0 tabular-nums text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{timeOf(change.startedAt)}</time>
    </>
  )
}

function ChangeRow({ change, open, onToggle, ...list }: { change: NoteChange; open: boolean; onToggle(): void } & HistoryListProps) {
  // With nothing to open it to, it is a line to read.
  const more = !!change.sessionId || !!whyNot(change) || mayUndo(change, list.canEdit) || !!list.actions.outcomes[change.id]
  const line: ReactNode = <Said change={change} {...list} />
  return (
    <li className={ROW_BOX} data-change={change.id}>
      {more ? <button type="button" className={PRESSED} aria-expanded={open} onClick={onToggle}>{line}</button> : <div className={ROW}>{line}</div>}
      {more && open && <Acts change={change} {...list} />}
    </li>
  )
}

function VersionRow({ id, at, onView }: { id: string; at: string; onView: HistoryListProps["onView"] }) {
  return (
    <li className={ROW_BOX}>
      <button type="button" data-version={id} className={`${PRESSED} !text-[var(--text-secondary)]`} onClick={() => onView({ id, at })}>
        <span aria-hidden className="flex w-6 shrink-0 justify-center"><span className="size-2 rounded-full border border-[var(--text-tertiary)]" /></span>
        <span className="min-w-0 flex-1">View the note at {timeOf(at)}</span>
        <ChevronRight size={14} aria-hidden className="shrink-0 text-[var(--text-tertiary)]" />
      </button>
    </li>
  )
}

export function HistoryList(props: HistoryListProps) {
  const [open, setOpen] = useState<string>()
  return (
    <>
      {props.days.map((day) => (
        <section key={day.label} aria-label={day.label}>
          <h3 className="sticky top-0 z-10 m-0 bg-[var(--bg)] px-2 pb-1 pt-3 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">{day.label}</h3>
          <ol className="m-0 p-0">
            {day.items.map((item) => item.kind === "version"
              ? <VersionRow key={item.id} id={item.id} at={item.at} onView={props.onView} />
              : <ChangeRow key={item.id} {...props} change={item.change} open={open === item.id} onToggle={() => setOpen(open === item.id ? undefined : item.id)} />)}
          </ol>
        </section>
      ))}
    </>
  )
}
