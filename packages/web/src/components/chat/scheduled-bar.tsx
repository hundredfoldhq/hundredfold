import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Clock } from '@/components/ui/icon'
import type { ScheduledMessageWire } from '@/lib/api'
import { formatWhen } from '@/lib/schedule-time'
import { DateTimePicker } from '@/routes/todos/pickers/date-time-picker'
import { PickerInline, PickerSheet } from '@/routes/todos/pickers/picker-shell'
import { isCoarsePointer } from '@/lib/terminal-input'
import { Button } from '@/components/ui/button'
import type { ScheduledMessages } from './use-scheduled-messages'

/* The strip above the composer while messages are scheduled for later: every pending one and any that failed in the
 * last week, each with the time it is due, its text, and what can be done with it. A pending row can be edited (its text
 * and its time), sent now, or cancelled; a failed one says why and is dismissed. It sits beside the queued bar and
 * carries the same margin below, because the floating composer pulls itself up over whatever sits above it. */

interface ScheduledBarProps {
  scheduled: ScheduledMessages
  /** The clock; tests pass a fixed one. */
  now?: () => Date
}


function senderLabel(row: ScheduledMessageWire): string | null {
  return row.from.kind === 'session' ? `from ${row.from.employee ?? 'a session'}` : null
}

export function ScheduledBar({ scheduled, now }: ScheduledBarProps) {
  const [open, setOpen] = useState(true)
  const { items } = scheduled
  if (items.length === 0) return null
  const clock = now ?? (() => new Date())
  const pending = items.filter((row) => row.status !== 'failed')
  const failed = items.length - pending.length
  const next = pending.find((row) => row.status === 'pending')
  const summary = [
    pending.length > 0 ? `${pending.length} scheduled${next ? `, next ${formatWhen(next.sendAt, clock())}` : ''}` : null,
    failed > 0 ? `${failed} not sent` : null,
  ].filter(Boolean).join(' · ')
  return (
    <section
      aria-label="Scheduled messages"
      data-scheduled-bar
      className="relative z-[12] mb-[var(--composer-overlap,0px)] shrink-0 px-[var(--space-4)] py-[var(--space-2)]"
    >
      <div className="mx-auto w-full max-w-[var(--chat-measure)] rounded-[var(--radius-lg)] bg-[var(--bg-secondary)] shadow-[var(--shadow-subtle)]">
        <button
          type="button"
          aria-expanded={open}
          data-testid="scheduled-toggle"
          onClick={() => setOpen((v) => !v)}
          className="focus-outline flex min-h-9 w-full cursor-pointer items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] border-none bg-transparent px-[var(--space-3)] text-left outline-none"
        >
          <Clock size={14} aria-hidden className="shrink-0 text-[var(--accent)]" />
          <span data-testid="scheduled-summary" className={`min-w-0 flex-1 truncate text-[length:var(--text-caption1)] ${failed > 0 && pending.length === 0 ? 'text-[var(--system-red)]' : 'text-[var(--text-secondary)]'}`}>{summary}</span>
          {open ? <ChevronDown size={14} aria-hidden className="shrink-0 text-[var(--text-quaternary)]" /> : <ChevronUp size={14} aria-hidden className="shrink-0 text-[var(--text-quaternary)]" />}
        </button>
        {open && (
          <ul data-testid="scheduled-list" className="m-0 max-h-[50dvh] list-none overflow-y-auto p-0 pb-[var(--space-1)]">
            {items.map((row) => <ScheduledRow key={row.id} row={row} scheduled={scheduled} clock={clock} />)}
          </ul>
        )}
      </div>
    </section>
  )
}

/** One action at a time on a row, its refusal said in the row it came from. */
function useRowAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That did not work, try again')
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, clear: () => setError(null) }
}

function RowHeader({ row, clock }: { row: ScheduledMessageWire; clock: () => Date }) {
  const sender = senderLabel(row)
  return (
    <div className="flex min-w-0 items-baseline gap-[var(--space-2)] text-[length:var(--text-caption1)]">
      {row.status === 'failed' ? (
        <>
          <span className="shrink-0 font-medium text-[var(--system-red)]">Not sent</span>
          <span className="shrink-0 tabular-nums text-[var(--text-tertiary)]">was due {formatWhen(row.sendAt, clock())}</span>
        </>
      ) : (
        <span data-testid="scheduled-when" className="shrink-0 font-medium tabular-nums text-[var(--accent)]">{row.status === 'sending' ? 'Sending…' : formatWhen(row.sendAt, clock())}</span>
      )}
      {sender && <span className="min-w-0 truncate text-[var(--text-tertiary)]">{sender}</span>}
    </div>
  )
}

function RowButtons({ row, scheduled, busy, onEdit, run }: {
  row: ScheduledMessageWire
  scheduled: ScheduledMessages
  busy: boolean
  onEdit: () => void
  run: (action: () => Promise<void>) => Promise<void>
}) {
  if (row.status === 'failed') {
    return <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-dismiss" disabled={busy} onClick={() => void run(() => scheduled.remove(row.id))}>Dismiss</Button>
  }
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-edit" disabled={busy} onClick={onEdit}>Edit</Button>
      <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-send-now" disabled={busy} onClick={() => void run(() => scheduled.sendNow(row.id))}>Send now</Button>
      <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-cancel" disabled={busy} onClick={() => void run(() => scheduled.remove(row.id))}>Cancel</Button>
    </>
  )
}

function ScheduledRow({ row, scheduled, clock }: { row: ScheduledMessageWire; scheduled: ScheduledMessages; clock: () => Date }) {
  const [editing, setEditing] = useState(false)
  const { busy, error, run, clear } = useRowAction()
  const failed = row.status === 'failed'
  const sending = row.status === 'sending'
  const keepEdit = (text: string) => scheduled.trackEdit(row.id, { text, original: row.message })
  const li = 'px-[var(--space-3)] py-[var(--space-2)] [&:not(:first-child)]:border-t [&:not(:first-child)]:border-[var(--separator)]'

  if (editing && !failed && !sending) {
    return (
      <li data-testid={`scheduled-row-${row.id}`} className={li}>
        <ScheduledEditor
          row={row}
          clock={clock}
          onText={keepEdit}
          onCancel={() => { scheduled.trackEdit(row.id, null); setEditing(false); clear() }}
          onSave={(patch) => run(async () => { await scheduled.edit(row.id, patch); scheduled.trackEdit(row.id, null); setEditing(false) })}
          busy={busy}
          error={error}
        />
      </li>
    )
  }
  return (
    <li data-testid={`scheduled-row-${row.id}`} data-status={row.status} className={li}>
      <RowHeader row={row} clock={clock} />
      <p data-testid="scheduled-preview" className="m-0 mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[length:var(--text-footnote)] text-[var(--text-primary)]">{row.message}</p>
      {failed && row.error && <p role="note" className="m-0 mt-0.5 break-words text-[length:var(--text-caption1)] text-[var(--system-red)]">{row.error}</p>}
      {error && error !== row.error && <p role="alert" className="m-0 mt-0.5 break-words text-[length:var(--text-caption1)] text-[var(--system-red)]">{error}</p>}
      {!sending && (
        <div className="-ml-[var(--space-3)] mt-1 flex flex-wrap items-center gap-x-1">
          <RowButtons row={row} scheduled={scheduled} busy={busy} onEdit={() => setEditing(true)} run={run} />
        </div>
      )}
    </li>
  )
}

type EditPatch = { message?: string; sendAt?: string }

/** What an edit changes: only the fields that differ from the row. */
function editPatch(row: ScheduledMessageWire, text: string, sendAt: string): EditPatch {
  const patch: EditPatch = {}
  if (text.trim() !== row.message.trim()) patch.message = text.trim()
  if (sendAt !== row.sendAt) patch.sendAt = sendAt
  return patch
}

function EditorKeys(onCancel: () => void, onSave: () => void, canSave: boolean) {
  return (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSave) {
      e.preventDefault()
      onSave()
    }
  }
}

function EditorFooter({ when, picking, onTogglePick, onCancel, onSave, canSave, busy }: {
  when: string
  picking: boolean
  onTogglePick: () => void
  onCancel: () => void
  onSave: () => void
  canSave: boolean
  busy: boolean
}) {
  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
      <Button type="button" size="sm" variant="secondary" className="max-md:min-h-11" data-testid="scheduled-edit-when" data-picker-anchor aria-expanded={picking} onClick={onTogglePick}>
        <Clock size={13} aria-hidden />
        {when}
      </Button>
      <span className="flex-1" />
      <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-edit-discard" disabled={busy} onClick={onCancel}>Discard</Button>
      <Button type="button" size="sm" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-edit-save" disabled={!canSave} onClick={onSave}>
        Save
      </Button>
    </div>
  )
}

/** The send time, through the shared picker: in flow under the row, or as a sheet on touch (a calendar that tall would
 *  leave the thread no room above the composer). */
function EditorTimePicker({ sendAt, clock, onPick, onClose }: { sendAt: string; clock: () => Date; onPick: (iso: string) => void; onClose: () => void }) {
  const sheet = isCoarsePointer()
  const picker = (
    <DateTimePicker
      value={sendAt}
      onCommit={(iso) => { if (iso) onPick(iso) }}
      onDone={onClose}
      sheet={sheet}
      testPrefix="scheduled-edit"
      time
      presets
      confirmLabel="Set time"
      now={clock}
    />
  )
  if (sheet) return <PickerSheet title="Send time" onClose={onClose} testId="scheduled-edit-picker">{picker}</PickerSheet>
  return <PickerInline label="Send time" onClose={onClose} testId="scheduled-edit-picker">{picker}</PickerInline>
}

/** The row in edit: the text, and the time through the shared picker. Saves only what changed. */
function ScheduledEditor({ row, clock, onText, onSave, onCancel, busy, error }: {
  row: ScheduledMessageWire
  clock: () => Date
  /** The text as it stands, so an edit the row outlived by firing is not lost with it. */
  onText: (text: string) => void
  onSave: (patch: EditPatch) => void
  onCancel: () => void
  busy: boolean
  error: string | null
}) {
  const [text, setText] = useState(row.message)
  const [sendAt, setSendAt] = useState(row.sendAt)
  const [picking, setPicking] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const editor = useRef<HTMLDivElement>(null)
  useEffect(() => { area.current?.focus() }, [])
  useEffect(() => { onText(text) }, [text]) // eslint-disable-line react-hooks/exhaustive-deps
  // The picker is taller than the strip's cap on a short pane: the strip scrolls, and the editor is kept in view as it opens.
  useEffect(() => { editor.current?.scrollIntoView?.({ block: 'nearest' }) }, [picking])

  const patch = editPatch(row, text, sendAt)
  const changed = Object.keys(patch).length > 0
  const save = () => (changed ? onSave(patch) : onCancel())
  return (
    <div ref={editor} data-testid="scheduled-editor" className="flex flex-col gap-[var(--space-2)]">
      <textarea
        ref={area}
        aria-label="Message"
        data-testid="scheduled-edit-text"
        value={text}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={EditorKeys(onCancel, save, !!text.trim())}
        className="w-full resize-y rounded-[var(--radius-md)] border-none bg-[var(--fill-tertiary)] p-[var(--space-2)] text-[16px] text-[var(--text-primary)] outline-none focus-visible:shadow-[0_0_0_2px_var(--accent)] md:text-[length:var(--text-footnote)]"
      />
      <EditorFooter when={formatWhen(sendAt, clock())} picking={picking} onTogglePick={() => setPicking((v) => !v)} onCancel={onCancel} onSave={save} canSave={!busy && !!text.trim() && changed} busy={busy} />
      {picking && <EditorTimePicker sendAt={sendAt} clock={clock} onPick={setSendAt} onClose={() => setPicking(false)} />}
      {error && <p role="alert" className="m-0 break-words text-[length:var(--text-caption1)] text-[var(--system-red)]">{error}</p>}
    </div>
  )
}
