import { useState } from "react"
import { undoRun, type UndoWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { RotateCcw } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { useCalendarWrite, writeError } from "../use-calendar"
import { ChangeGroup, ChangeRow } from "./change-row"
import { countOf, undoText } from "./run-text"
import { useRun, useUndoPreview } from "./use-runs"
import { InlineMessage } from "@/components/ui/inline-message"

/** What goes back and what stays, before an undo as after it. */
function Parts({ undo, done, owner, runId }: { undo: UndoWire; done: boolean; owner: string | undefined; runId: string }) {
  const zone = useTimeZone()
  const changes = useRun(owner, runId).data?.changes ?? []
  const { restored, notRestored } = undo
  return (
    <>
      <ChangeGroup label={done ? "Put back" : "Will be put back"} count={restored.length}>
        {restored.map((item) => <ChangeRow key={`${item.op} ${item.todoId} ${item.blockId}`} todoId={item.todoId} title={item.title} to={undoText(item, changes, zone)} />)}
      </ChangeGroup>
      <ChangeGroup label={done ? "Left as it is" : "Will stay as it is"} count={notRestored.length}>
        {notRestored.map((item) => <ChangeRow key={`${item.op} ${item.todoId} ${item.blockId}`} todoId={item.todoId} title={item.title} to={item.reason} />)}
      </ChangeGroup>
    </>
  )
}

/** Changes the reader may not be told of are undone with the rest, so that much is said. */
function Hidden({ undo, done }: { undo: UndoWire; done: boolean }) {
  if (!undo.hidden) return null
  return (
    <p className="text-[12.5px] text-[var(--text-primary)]">
      This run also changed work on boards you are not on, which is not listed. {done ? "It went back too, unless it had changed since." : "It goes back too, unless it has changed since."}
    </p>
  )
}

const leftOver = (count: number): string => (count === 0 ? "" : ` ${countOf(count, "change")} ${count === 1 ? "was" : "were"} left as ${count === 1 ? "it is" : "they are"}.`)

function Result({ undone, onClose, ...rest }: { undone: UndoWire; owner: string | undefined; runId: string; onClose: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="undo-result">
      <InlineMessage level="success" className="text-[13px]">
        Run undone. {countOf(undone.restored.length, "change")} put back.{leftOver(undone.notRestored.length)}
      </InlineMessage>
      <Parts undo={undone} done {...rest} />
      <Hidden undo={undone} done />
      <Button onClick={onClose} className="self-end max-[700px]:!h-11 max-[700px]:w-full">Done</Button>
    </div>
  )
}

const intro = ({ restored, notRestored, hidden }: UndoWire): string => {
  if (restored.length > 0) return "Other work the scheduler placed may move to make room. Nothing you changed since the run is touched."
  if (hidden) return "Nothing you can see here goes back."
  return notRestored.length > 0 ? "There is nothing to put back: everything this run did has changed since." : "This run changed nothing, so there is nothing to put back."
}

/** Undo, told before it is done: what goes back, and what does not because it changed since (FR-057). */
export function UndoRun({ owner, runId, onClose }: { owner: string | undefined; runId: string; onClose: () => void }) {
  const write = useCalendarWrite()
  const [undone, setUndone] = useState<UndoWire | null>(null)
  const preview = useUndoPreview(owner, runId, undone === null && !write.pending)
  if (undone) return <Result undone={undone} owner={owner} runId={runId} onClose={onClose} />
  if (preview.isError) return <InlineMessage level="warning" role="alert" className="text-[13px]">This run can&apos;t be undone. {writeError(preview.error)}.</InlineMessage>
  if (!preview.data) return <p role="status" className="text-[13px] text-[var(--text-secondary)]">Working out what would go back…</p>
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="undo-preview">
      <p className="text-[13px] text-[var(--text-primary)]">{intro(preview.data)}</p>
      <Parts undo={preview.data} done={false} owner={owner} runId={runId} />
      <Hidden undo={preview.data} done={false} />
      {write.error && <InlineMessage level="warning" role="alert" className="text-[12.5px]">{write.error}</InlineMessage>}
      <div className="flex justify-end gap-2 max-[700px]:flex-col-reverse">
        <Button variant="secondary" onClick={onClose} className="max-[700px]:!h-11 max-[700px]:w-full">Keep it</Button>
        <Button
          disabled={write.pending || (preview.data.restored.length === 0 && !preview.data.hidden)}
          onClick={() => write.run(async () => setUndone(await undoRun(runId)))}
          className="max-[700px]:!h-11 max-[700px]:w-full"
        >
          <RotateCcw aria-hidden />
          {write.pending ? "Undoing…" : "Undo run"}
        </Button>
      </div>
    </div>
  )
}
