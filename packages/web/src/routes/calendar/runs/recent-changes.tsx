import { useState } from "react"
import { undoChange, type RecentChangeWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { ChevronDown, ChevronRight, RotateCcw } from "@/components/ui/icon"
import { EventActor, useViewer } from "@/routes/todos/attribution"
import { displayNameOf, OPERATOR_ASSIGNEE, type Viewer } from "@/routes/todos/util"
import { useEmployeesByName, useOrg } from "@/routes/todos/use-todos"
import { sentence, whenText } from "../labels"
import { useCalendarWrite, useToday, writeError } from "../use-calendar"
import { automaticWho, changeWords, namedWho, recentRows, setText, whyNotUndoable } from "./change-text"
import { ChangeLines } from "./change-row"
import { useChanges } from "./use-changes"
import { InlineMessage } from "@/components/ui/inline-message"
import { Banner } from "@/components/ui/banner"

type ByName = ReturnType<typeof useEmployeesByName>

interface RowProps {
  timeZone: string
  byName: ByName
  onOpenRun: (id: string) => void
}

const CARD = "min-w-0 rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"

/** The operator's hand on somebody's calendar is "You" to the operator alone. */
function nameOf(actor: string, byName: ByName, viewer: Viewer): string {
  return displayNameOf(actor === "operator" ? OPERATOR_ASSIGNEE : actor.replace(/^employee:/, ""), byName, viewer)
}

/** When it was changed, and by whom. */
function Heading({ change, byName }: { change: RecentChangeWire; byName: ByName }) {
  const at = useToday()
  const viewer = useViewer()
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-[12.5px] font-semibold tabular-nums">
      {whenText(change.at, at)}
      <span className="min-w-0 break-words font-normal text-[var(--text-secondary)]">
        {change.actorLabel
          ? <EventActor actor={change.actor} label={change.actorLabel} byName={byName}>{null}</EventActor>
          : namedWho(change) ?? <EventActor actor={change.actor} byName={byName}>{nameOf(change.actor, byName, viewer)}</EventActor>}
      </span>
    </p>
  )
}

/** What changed, with the reason given for it. A run always gives one, so a missing one was kept back. */
function What({ change, timeZone }: { change: RecentChangeWire; timeZone: string }) {
  const { zone } = useToday()
  const { title, from, to } = changeWords(change, { zone, calendar: timeZone })
  return <ChangeLines todoId={change.todoId} title={title} from={from} to={to} why={change.reason} withheld={change.source === "run" && change.reason === null} />
}

/**
 * Take one change back. `undoable` was true when the list was read, so the gateway may still refuse, and the row says
 * why in its words. The list is read again after every try: one undo may put two rows back, and a refusal that can be
 * put right (a schedule still in use) leaves the button there to press again.
 */
function Undo({ change }: { change: RecentChangeWire }) {
  const viewer = useViewer()
  const write = useCalendarWrite(change.todoId)
  const [undone, setUndone] = useState(false)
  if (undone) return <InlineMessage level="success" className="pt-1 font-semibold">Undone.</InlineMessage>
  const refused = write.error && <InlineMessage level="warning" role="alert" className="pt-1">Not undone. {sentence(write.error)}</InlineMessage>
  if (!change.undoable && !write.pending) return refused || <p className="pt-1 text-[var(--text-secondary)]">{whyNotUndoable(change, viewer)}</p>
  return (
    <>
      {refused}
      <Button
        variant="secondary"
        size="sm"
        disabled={write.pending}
        onClick={() => write.run(() => undoChange(change.id), () => setUndone(true))}
        className="mt-1 max-[700px]:!h-11"
      >
        <RotateCcw aria-hidden />
        {write.pending ? "Undoing…" : "Undo"}
      </Button>
    </>
  )
}

/** A run's change is undone with the rest of that run, from the run. */
function OpenRun({ change, onOpenRun }: { change: RecentChangeWire; onOpenRun: (id: string) => void }) {
  const { runId } = change
  if (!runId) return null
  return <Button variant="secondary" size="sm" onClick={() => onOpenRun(runId)} className="mt-1 max-[700px]:!h-11">Open the run</Button>
}

function OneRow({ change, timeZone, byName, onOpenRun }: RowProps & { change: RecentChangeWire }) {
  return (
    <div className={CARD}>
      <Heading change={change} byName={byName} />
      <What change={change} timeZone={timeZone} />
      {automaticWho(change) ? <OpenRun change={change} onOpenRun={onOpenRun} /> : <Undo change={change} />}
    </div>
  )
}

/** What one automatic pass did: how much, and each change when asked. */
function SetRow({ changes, timeZone, byName, onOpenRun }: RowProps & { changes: RecentChangeWire[] }) {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className={CARD}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="focus-outline flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-sm)] text-left outline-none max-[700px]:min-h-11">
        <span className="min-w-0 flex-1">
          <Heading change={changes[0]!} byName={byName} />
          <span className="block text-[var(--text-secondary)]">{setText(changes)}</span>
        </span>
        <Chevron size={14} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      </button>
      {open && <div className="flex flex-col gap-1.5 pt-1.5">{changes.map((change) => <What key={change.id} change={change} timeZone={timeZone} />)}</div>}
      <OpenRun change={changes[0]!} onOpenRun={onOpenRun} />
    </div>
  )
}

/** What anybody but the calendar's owner changed on it, newest first, with Undo (FR-072). */
export function RecentChanges({ owner, timeZone, onOpenRun }: { owner: string | undefined; timeZone: string; onOpenRun: (id: string) => void }) {
  const read = useChanges(owner)
  const byName = useEmployeesByName(useOrg().data?.employees)
  if (read.isError && !read.data) {
    return (
      <Banner level="warning" role="alert" action={<Button variant="secondary" onClick={() => void read.refetch()}>Try again</Button>}>
        Couldn&apos;t load the changes. {writeError(read.error)}
      </Banner>
    )
  }
  if (!read.data) return <p role="status" className="text-[13px] text-[var(--text-secondary)]">Loading the changes…</p>
  if (read.data.length === 0) return <p className="text-[13px] text-[var(--text-secondary)]">No changes by anyone else. What agents, other people, the scheduler and Google Calendar change is listed here.</p>
  const row = { timeZone, byName, onOpenRun }
  return (
    <ul className="flex flex-col gap-1" data-testid="recent-changes">
      {recentRows(read.data).map((entry) => (
        <li key={entry.kind === "one" ? entry.change.id : entry.changes[0]!.id} className="min-w-0">
          {entry.kind === "one" ? <OneRow change={entry.change} {...row} /> : <SetRow changes={entry.changes} {...row} />}
        </li>
      ))}
    </ul>
  )
}
