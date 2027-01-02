// The rows of a note's history. A row says who, what and when, and opens to its lines in the note and what can be done
// about it; a saved version is looked at before anything is done with it.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { ChevronRight } from "@/components/ui/icon"
import { useOperatorSelf } from "@/hooks/use-operator-self"
import { useMember } from "@/hooks/use-principal"
import { api } from "@/lib/api"
import { useSettings } from "@/routes/settings-provider"
import type { NoteChange } from "./api"
import { timeOf, who, whatWasDone, type HistoryDay, type HistoryItem, type Words } from "./history-words"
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
  onMark(marked: Marked | null): void
}

type Row = Extract<HistoryItem, { kind: "change" }>

/** The lines of the note an open row points at, and the agent whose they are. */
export interface Marked {
  lines: string[]
  agent?: string
  /** Which opening of a row this is: the note is scrolled once for each, and not as the row's lines change. */
  opening: number
}

/** The chat an agent made the change from, for whoever may open it. */
function Chat({ id }: { id: string }) {
  // A board member is only ever named a chat of their own, which has an address of its own in their app.
  const member = useMember() !== null
  const chat = useQuery({ queryKey: ["sessions", id, "name"], queryFn: () => api.getSession(id, { messages: false }), retry: false, enabled: !member })
  const title = (chat.data as { title?: string | null } | undefined)?.title
  return (
    <Link to={member ? `/employees/${encodeURIComponent(id)}` : sessionPath(id)} className="max-w-full truncate py-1.5 text-[var(--accent)] underline">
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
function whyNot(changes: readonly NoteChange[]): string | undefined {
  const one = changes.length === 1
  // A row's changes are all taken back, or none of them.
  if (changes[0]!.undoneBy !== null) return one ? "This was taken back." : "These were taken back."
  if (changes.some((change) => change.undoable) || changes[0]!.kind === "made") return undefined
  return `Part of ${one ? "this change" : "these changes"} was not recorded, so ${one ? "it" : "they"} cannot be taken back.`
}

const mayUndo = (changes: readonly NoteChange[], canEdit: boolean): boolean => canEdit && !whyNot(changes) && changes[0]!.kind !== "made"

/** What came of asking, or why there is nothing to ask, with the version that is the way back where there is one. */
function Answered({ row, ...list }: { row: Row } & HistoryListProps) {
  const outcome = list.actions.outcomes[row.id]
  if (outcome) {
    return (
      <>
        <p className={QUIET}>{said(outcome)}</p>
        {outcome.stopped?.version && <Before version={outcome.stopped.version} {...list} />}
      </>
    )
  }
  const why = whyNot(row.changes)
  if (!why) return null
  return (
    <>
      <p className={QUIET}>{why}</p>
      {row.changes[0]!.undoneBy === null && <Before version={row.changes.find((change) => change.version)?.version ?? null} {...list} />}
    </>
  )
}

const undoWords = ({ changes }: Row): string => {
  if (changes[0]!.kind === "restore") return "Take back the restore"
  return changes.length === 1 ? "Undo this change" : `Undo these ${changes.length} changes`
}

/** The chat they were all made from, if they were made from one. */
function chatOf({ changes }: Row): string | undefined {
  const [first] = changes
  return changes.every((change) => change.sessionId === first!.sessionId) ? first!.sessionId : undefined
}

function Acts({ row, ...list }: { row: Row } & HistoryListProps) {
  // Refused with a version to go back to, it is not asked again.
  const refused = !!list.actions.outcomes[row.id]?.stopped?.version
  const chat = chatOf(row)
  return (
    <div className="flex flex-col items-start gap-1.5 pb-3 pl-[42px] pr-2 text-[length:var(--text-footnote)]">
      {chat && <Chat id={chat} />}
      <Answered row={row} {...list} />
      {mayUndo(row.changes, list.canEdit) && !refused && (
        <Button variant="secondary" size="sm" disabled={list.actions.busy} onClick={() => void list.actions.undo(row.id, row.changes)}>
          {undoWords(row)}
        </Button>
      )}
    </div>
  )
}

/** The reader's own picture, which only the one operator can have set. Otherwise only its room: initials beside "You" say nothing. */
function OwnPicture() {
  const member = useMember()
  const { mode } = useOperatorSelf()
  const { settings } = useSettings()
  return <span data-note-own-picture className="flex size-6 items-center justify-center text-[15px] leading-none">{!member && mode !== "shared" ? settings.operatorEmoji : null}</span>
}

function Picture({ change }: { change: NoteChange }) {
  if (change.you) return <OwnPicture />
  if (!change.agent) return <HumanAvatar name={change.by} size={PICTURE} round />
  return <EmployeeAvatar name={change.by} size={PICTURE} fontSize={15} />
}

function Said({ row, ...list }: { row: Row } & HistoryListProps) {
  const first = row.changes[0]!
  const latest = row.changes.at(-1)!.startedAt
  const taken = first.undoneBy !== null
  return (
    <>
      <span aria-hidden className="flex shrink-0"><Picture change={first} /></span>
      <span className="min-w-0 flex-1 break-words">
        <span className={taken ? "text-[var(--text-tertiary)] line-through" : undefined}>
          <span className="font-[var(--weight-semibold)]">{who(first, list.words)}</span> {whatWasDone(row.changes, list.changes, list.words)}
        </span>
        {taken && <span className="sr-only">, taken back</span>}
      </span>
      <time dateTime={latest} className="shrink-0 tabular-nums text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{timeOf(latest)}</time>
    </>
  )
}

const NO_LINES: string[] = []

/** What the row points at in the note. A made note and a restore are the whole of it, and point at nothing. */
const linesOf = ({ changes }: Row, words: Words): string[] =>
  changes[0]!.kind === "edit" || changes[0]!.kind === "undo" ? words.lines(changes) : NO_LINES

/** Tells of the open row's lines, until it is shut. `opening` is 0 for a row that is shut. */
function useMarking(row: Row, opening: number, { words, onMark }: HistoryListProps): boolean {
  const lines = linesOf(row, words)
  const marked = opening ? lines.join(" ") : ""
  const agent = row.changes[0]!.agent ? row.changes[0]!.by : undefined
  useEffect(() => {
    if (!marked) return
    onMark({ lines: marked.split(" "), agent, opening })
    return () => onMark(null)
  }, [marked, agent, opening, onMark])
  return lines.length > 0
}

/** Whether there is anything under a row besides its lines in the note. */
const holdsMore = (row: Row, { canEdit, actions }: HistoryListProps): boolean =>
  !!chatOf(row) || !!whyNot(row.changes) || mayUndo(row.changes, canEdit) || !!actions.outcomes[row.id]

function ChangeRow({ row, opening, onToggle, ...list }: { row: Row; opening: number; onToggle(): void } & HistoryListProps) {
  const open = opening > 0
  const pointing = useMarking(row, opening, list)
  // With nothing to open it to, it is a line to read.
  const more = pointing || holdsMore(row, list)
  const line: ReactNode = <Said row={row} {...list} />
  const opened = more && open
  return (
    // The row and what belongs to it are one thing.
    <li className={`${ROW_BOX} ${opened ? "rounded-[var(--radius-md)] bg-[var(--fill-quaternary)]" : ""}`} data-change={row.id} data-open={opened || undefined}>
      {more ? <button type="button" className={opened ? `${ROW} cursor-pointer` : PRESSED} aria-expanded={open} onClick={onToggle}>{line}</button> : <div className={ROW}>{line}</div>}
      {opened && <Acts row={row} {...list} />}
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
  const [open, setOpen] = useState<{ id: string; opening: number }>()
  const openings = useRef(0)
  const toggle = (id: string) => setOpen(open?.id === id ? undefined : { id, opening: ++openings.current })
  return (
    <>
      {props.days.map((day) => (
        <section key={day.label} aria-label={day.label}>
          <h3 className="sticky top-0 z-10 m-0 bg-[var(--bg)] px-2 pb-1 pt-3 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">{day.label}</h3>
          <ol className="m-0 p-0">
            {day.items.map((item) => item.kind === "version"
              ? <VersionRow key={item.id} id={item.id} at={item.at} onView={props.onView} />
              : <ChangeRow key={item.id} {...props} row={item} opening={open?.id === item.id ? open.opening : 0} onToggle={() => toggle(item.id)} />)}
          </ol>
        </section>
      ))}
    </>
  )
}
