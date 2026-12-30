import { useState } from "react"
import { deferDayLoad, markChangesSeen, replanFromNow, type BlockChangeWire, type CalendarWire, type SyncWire } from "@/lib/calendar-api"
import { ArrowRight, Check, Clock, RefreshCw, RotateCcw } from "@/components/ui/icon"
import { useMember } from "@/hooks/use-principal"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { boardLook, boardProps } from "../board"
import { whenText, WITHHELD } from "../labels"
import type { DayModel } from "../model"
import { dayShort } from "../time"
import { useCalendarSettings, useCalendarWrite, useToday } from "../use-calendar"
import { answerBeside, type SchedulerState } from "./run-text"
import type { RunsView } from "./runs-dialog"
import { changesHeading, changeSpanText, syncFault } from "./status-text"
import { useRunNow } from "./use-runs"
import { InlineMessage } from "@/components/ui/inline-message"

export interface StatusProps {
  data: CalendarWire
  owner: string | undefined
  /** The days shown, of which one may be over its capacity. */
  days: DayModel[]
  sheet: boolean
}

const SMALL = "cal-bt cal-bt--soft cal-bt--sm max-[700px]:!h-11"
const PLAIN = "cal-bt cal-bt--soft max-[700px]:!h-11"

/** What the scheduler moved since its owner last looked, each with its reason (FR-034). */
function Moves({ changes, data }: { changes: BlockChangeWire[]; data: CalendarWire }) {
  const { zone } = useToday()
  return (
    <ul className="flex max-h-[260px] flex-col gap-2 overflow-y-auto" data-testid="changes-review">
      {changes.map((change) => {
        const why = change.reasonWithheld ? WITHHELD : change.reason
        return (
          <li key={change.blockId} className="flex gap-2.5 text-[13px] font-medium leading-[18px]">
            <b className="cal-dot mt-[5px]" {...boardProps(boardLook(data, change.board))} aria-hidden />
            <span className="min-w-0 break-words">
              {change.title ?? change.todoId}
              <small className="block text-[12px] font-normal leading-4 text-[var(--text-secondary)]">{changeSpanText(change, zone)}{why && `. ${why}`}</small>
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** When Google last synced, or why it does not (FR-009). Nothing when none is connected. */
function Google({ sync }: { sync: SyncWire }) {
  const at = useToday()
  // A member has no Settings tab: their own page is in the account menu.
  const where = useMember() ? "the account menu's Calendar settings" : "Settings → Calendar"
  if (!sync.connected) return null
  const synced = sync.lastSyncAt ? `Synced ${whenText(sync.lastSyncAt, at)}` : "Not synced yet"
  return (
    <>
      <dt>Google</dt>
      <dd>
        {sync.lastError
          ? <InlineMessage level="warning" role="alert" as="span" className="text-[12.5px] leading-[17px]"><b>Google Calendar isn&apos;t syncing:</b> {syncFault(sync, where)} {sync.lastSyncAt ? `Last ${synced.toLowerCase()}` : synced}.</InlineMessage>
          : synced}
      </dd>
    </>
  )
}

/** The first day shown that is over capacity, and the offer to move its least pressing work later (FR-035). */
function OverCapacity({ days, owner }: { days: DayModel[]; owner: string | undefined }) {
  const write = useCalendarWrite()
  const [moved, setMoved] = useState<string | null>(null)
  const day = days.find((other) => other.load?.level === "over")
  if (!day?.load) return moved ? <InlineMessage level="success">{moved}</InlineMessage> : null
  const over = formatMinutes(Math.max(0, day.load.plannedMin - day.load.freeMin))
  return (
    <section aria-label="Over capacity" className="flex flex-col items-start gap-2 border-t border-[var(--separator)] pt-2.5">
      <p><b className="font-semibold">{dayShort(day.day)} is over capacity{over === "0m" ? "" : ` by ${over}`}.</b>{write.error && <InlineMessage level="warning" role="alert" as="span" className="text-[12.5px] leading-[17px]"> {write.error}</InlineMessage>}</p>
      <button type="button" className={SMALL} disabled={write.pending} onClick={() => write.run(() => deferDayLoad(owner, day.day), () => setMoved(`Moved work off ${dayShort(day.day)}`))}>
        <ArrowRight size={13} aria-hidden />Move lowest-priority work
      </button>
    </section>
  )
}

/** What is wrong in the config file, and apart from it what holds the runs though the file is not at fault. */
function Problems({ problems, runsHeld }: { problems: readonly string[]; runsHeld: string | null }) {
  return (
    <>
      {problems.length > 0 && (
        <ul aria-label="Problems in the config file" className="list-disc pl-5 text-[12px]">
          {problems.map((problem) => <li key={problem} className="break-words">{problem}</li>)}
        </ul>
      )}
      {runsHeld && <p className="break-words text-[12px]">{runsHeld}</p>}
    </>
  )
}

/** The last run, when there is something of it to take back. */
const undoableOf = (lastRun: CalendarWire["lastRun"]): string | null =>
  (lastRun?.status === "applied" && lastRun.changeCount > 0 ? lastRun.id : null)

/** What a person does about the plan as a whole: place it again (FR-036), ask for a run, or say the changes were seen. */
function Actions({ owner, changed, now, onHistory, onSeen }: { owner: string | undefined; changed: boolean; now: ReturnType<typeof useRunNow>; onHistory: () => void; onSeen: () => void }) {
  const write = useCalendarWrite()
  return (
    <>
      {write.error && <InlineMessage level="warning" role="alert" className="text-[12.5px] leading-[17px]">{write.error}</InlineMessage>}
      <div className="cal-pop__f">
        <button type="button" className={PLAIN} disabled={write.pending} onClick={() => write.run(() => replanFromNow(owner))}><RefreshCw size={14} aria-hidden />Re-plan from now</button>
        {changed && <button type="button" className={PLAIN} disabled={write.pending} onClick={() => write.run(() => markChangesSeen(owner), onSeen)}><Check size={14} aria-hidden />Mark reviewed</button>}
        <span className="cal-grow" />
        <button type="button" className="cal-bt cal-bt--quiet max-[700px]:!h-11" aria-label="Run the scheduler now" title="Run the scheduler now" disabled={now.pending} onClick={now.press}>Run now</button>
        <button type="button" className="cal-bt cal-bt--quiet max-[700px]:!h-11" aria-label="Calendar history" onClick={onHistory}><Clock size={14} aria-hidden />History</button>
      </div>
    </>
  )
}

/** What the panel is headed by: what moved and when, and the Undo of the run that moved it. */
function Heading({ data, go }: { data: CalendarWire; go: (view: RunsView) => void }) {
  const at = useToday()
  const { changedSinceSeen: changes, lastRun } = data
  const runId = undoableOf(lastRun)
  const ran = lastRun ? ` at ${whenText(lastRun.startedAt, at)}` : ""
  return (
    <header className="cal-pop__h">
      <h2>{changes.length > 0 ? `${changesHeading(changes)}${ran}` : "Scheduler"}</h2>
      {runId && <button type="button" className={SMALL} aria-label="Undo the last run" onClick={() => go({ at: "undo", runId })}><RotateCcw size={13} aria-hidden />Undo</button>}
    </header>
  )
}

/** Everything behind the status button: what moved, how the scheduler and Google stand, and what can be done about them. */
export function StatusPanel({ data, owner, days, state, go, onClose }: StatusProps & { state: SchedulerState; go: (view: RunsView) => void; onClose: () => void }) {
  const { configProblems = [], runsHeld = null } = useCalendarSettings(owner).data ?? {}
  const now = useRunNow(owner, data.lastRun)
  const answer = answerBeside(now.message, state.held)
  const changes = data.changedSinceSeen
  return (
    <div className="cal cal-pop" data-testid="scheduler-bar">
      <Heading data={data} go={go} />
      {changes.length > 0 && <Moves changes={changes} data={data} />}
      <div role="status"><dl className="cal-facts">
        <dt>Scheduler</dt>
        <dd className="flex flex-wrap gap-x-1.5"><b className={state.warn ? "font-semibold text-[var(--warning-soft-foreground)]" : "font-medium"}>{state.label}</b><span>{state.line}</span></dd>
        <Google sync={data.sync} />
      </dl></div>
      {state.held && <Problems problems={configProblems} runsHeld={runsHeld} />}
      {answer && <InlineMessage level="warning" role="alert" className="text-[12px]">{answer}</InlineMessage>}
      <OverCapacity days={days} owner={owner} />
      <Actions owner={owner} changed={changes.length > 0} now={now} onHistory={() => go({ at: "runs" })} onSeen={onClose} />
    </div>
  )
}
