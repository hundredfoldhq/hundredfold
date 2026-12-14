import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Clock } from '@/components/ui/icon'
import type { ScheduledMessageWire } from '@/lib/api'
import { formatWhen } from '@/lib/schedule-time'
import { DateTimePicker } from '@/routes/todos/pickers/date-time-picker'
import { PickerSheet, usePickerArrows } from '@/routes/todos/pickers/picker-shell'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { isCoarsePointer } from '@/lib/terminal-input'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { ScheduledMessages } from './use-scheduled-messages'
import { takeScheduledEdit, useScheduledEditRequest } from './scheduled-edit-request'
import { COMPOSER_MEASURE_CLASS } from './chat-composer-presentation'

/* The strip above the composer while messages are scheduled for later: every pending one and any that failed in the
 * last week, each with the time it is due, its text, and what can be done with it. A pending row can be edited (its text
 * and its time), sent now, or cancelled; a failed one says why and is dismissed. It sits beside the queued bar and
 * carries the same margin below, because the floating composer pulls itself up over whatever sits above it. */

interface ScheduledBarProps {
  scheduled: ScheduledMessages
  /** The chat the strip belongs to: a request from the context inspector to edit one of its messages is addressed to it. */
  sessionId?: string | null
  /** The clock; tests pass a fixed one. */
  now?: () => Date
}


function senderLabel(row: ScheduledMessageWire): string | null {
  return row.from.kind === 'session' ? `from ${row.from.employee ?? 'a session'}` : null
}

/** The header line: how many are waiting and when the next goes, and how many did not go. */
function summaryOf(items: readonly ScheduledMessageWire[], clock: () => Date): { text: string; failed: number; pending: number } {
  const pending = items.filter((row) => row.status !== 'failed')
  const failed = items.length - pending.length
  const next = pending.find((row) => row.status === 'pending')
  const waiting = pending.length > 0 ? `${pending.length} scheduled${next ? `, next ${formatWhen(next.sendAt, clock())}` : ''}` : null
  const text = [waiting, failed > 0 ? `${failed} not sent` : null].filter(Boolean).join(' · ')
  return { text, failed, pending: pending.length }
}

/** The context inspector's request to edit one of this chat's messages, while that message is listed: the strip expands for it.
 *  A request for a message that is no longer listed (it fired, or was cancelled) is dropped, not held for the next one. */
function useAskedEdit(sessionId: string | null, items: readonly ScheduledMessageWire[], expand: () => void) {
  const request = useScheduledEditRequest(sessionId)
  const asked = request && items.some((row) => row.id === request.id) ? request : null
  useEffect(() => {
    if (asked) expand()
  }, [asked])
  useEffect(() => {
    if (request && sessionId && !asked && items.length > 0) takeScheduledEdit(sessionId, request.seq)
  }, [request, asked, items.length, sessionId])
  return asked
}

export function ScheduledBar({ scheduled, sessionId = null, now }: ScheduledBarProps) {
  const { items } = scheduled
  // On a phone the strip opens as the mock-up's one line (the count and the next time) and expands on a tap, unless a message
  // failed: that one wants seeing.
  const [open, setOpen] = useState(() => !isCoarsePointer() || items.some((row) => row.status === 'failed'))
  const asked = useAskedEdit(sessionId, items, () => setOpen(true))
  if (items.length === 0) return null
  const clock = now ?? (() => new Date())
  const { text: summary, failed, pending } = summaryOf(items, clock)
  return (
    <section
      aria-label="Scheduled messages"
      data-scheduled-bar
      className="relative z-[12] mb-[var(--composer-overlap,0px)] shrink-0 py-[var(--space-2)]"
    >
      {/* The composer's own measure box, so the strip lines up edge for edge with the composer card below it. */}
      <div data-scheduled-measure className={COMPOSER_MEASURE_CLASS}>
      {/* The Hero strip: a secondary surface, a clock and the summary on its header, one row per message below. */}
      <div className="w-full rounded-[var(--radius-lg)] bg-surface-secondary">
        <button
          type="button"
          aria-expanded={open}
          data-testid="scheduled-toggle"
          onClick={() => setOpen((v) => !v)}
          className="focus-outline flex min-h-9 max-md:min-h-11 w-full cursor-pointer items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] border-none bg-transparent px-[var(--space-3)] text-left outline-none"
        >
          <Clock size={14} aria-hidden className={`shrink-0 ${failed > 0 && pending === 0 ? 'text-[var(--danger-soft-foreground)]' : 'text-[var(--text-secondary)]'}`} />
          <span data-testid="scheduled-summary" className={`min-w-0 flex-1 truncate text-[length:var(--text-caption1)] font-semibold tabular-nums ${failed > 0 && pending === 0 ? 'text-[var(--danger-soft-foreground)]' : 'text-[var(--text-secondary)]'}`}>{summary}</span>
          {open ? <ChevronDown size={14} aria-hidden className="shrink-0 text-[var(--text-quaternary)]" /> : <ChevronUp size={14} aria-hidden className="shrink-0 text-[var(--text-quaternary)]" />}
        </button>
        {open && (
          <ul data-testid="scheduled-list" className="m-0 max-h-[50dvh] list-none overflow-y-auto p-0 pb-[var(--space-1)]">
            {items.map((row) => <ScheduledRow key={row.id} row={row} scheduled={scheduled} clock={clock} editRequest={asked?.id === row.id ? { sessionId, seq: asked.seq } : null} />)}
          </ul>
        )}
      </div>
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
    <div className="flex min-w-0 items-center gap-[var(--space-2)] text-[length:var(--text-caption1)]">
      {row.status === 'failed' ? (
        <>
          <span className="shrink-0 font-semibold text-[var(--danger-soft-foreground)]">Not sent</span>
          <span className="shrink-0 tabular-nums text-[var(--text-secondary)]">was due {formatWhen(row.sendAt, clock())}</span>
        </>
      ) : (
        <span data-testid="scheduled-when" className="shrink-0 rounded-lg bg-[var(--surface)] px-2 py-0.5 font-semibold tabular-nums text-[var(--text-primary)]">{row.status === 'sending' ? 'Sending…' : formatWhen(row.sendAt, clock())}</span>
      )}
      {sender && <span className="min-w-0 truncate text-[var(--text-secondary)]">{sender}</span>}
    </div>
  )
}

/** The strip's actions read as links, as the mock-up draws them: the accent for what keeps the message, the danger tone for what drops it. */
const ACCENT_LINK = 'text-[var(--accent-soft-foreground)]'
const DANGER_LINK = 'text-[var(--danger-soft-foreground)]'

function RowButtons({ row, scheduled, busy, onEdit, run }: {
  row: ScheduledMessageWire
  scheduled: ScheduledMessages
  busy: boolean
  onEdit: () => void
  run: (action: () => Promise<void>) => Promise<void>
}) {
  if (row.status === 'failed') {
    return <Button type="button" size="sm" variant="ghost" className={`max-md:min-h-11 max-md:min-w-11 ${DANGER_LINK}`} data-testid="scheduled-dismiss" disabled={busy} onClick={() => void run(() => scheduled.remove(row.id))}>Dismiss</Button>
  }
  return (
    <>
      <Button type="button" size="sm" variant="ghost" className={`max-md:min-h-11 max-md:min-w-11 ${ACCENT_LINK}`} data-testid="scheduled-edit" disabled={busy} onClick={onEdit}>Edit</Button>
      <Button type="button" size="sm" variant="ghost" className={`max-md:min-h-11 max-md:min-w-11 ${ACCENT_LINK}`} data-testid="scheduled-send-now" disabled={busy} onClick={() => void run(() => scheduled.sendNow(row.id))}>Send now</Button>
      <Button type="button" size="sm" variant="ghost" className={`max-md:min-h-11 max-md:min-w-11 ${DANGER_LINK}`} data-testid="scheduled-cancel" disabled={busy} onClick={() => void run(() => scheduled.remove(row.id))}>Cancel</Button>
    </>
  )
}

/** Puts the row in edit when the context inspector asked for it, then marks the request handled. A failed or sending row is
 *  never drawn as an editor, so a request that reaches one changes nothing. */
function useEditOnRequest(request: { sessionId: string | null; seq: number } | null, edit: () => void) {
  useEffect(() => {
    if (!request) return
    edit()
    if (request.sessionId) takeScheduledEdit(request.sessionId, request.seq)
  }, [request])
}

function ScheduledRow({ row, scheduled, clock, editRequest }: {
  row: ScheduledMessageWire
  scheduled: ScheduledMessages
  clock: () => Date
  /** Set while the context inspector has asked for this row's editor. */
  editRequest: { sessionId: string | null; seq: number } | null
}) {
  const [editing, setEditing] = useState(false)
  const { busy, error, run, clear } = useRowAction()
  const failed = row.status === 'failed'
  const sending = row.status === 'sending'
  useEditOnRequest(editRequest, () => setEditing(true))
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
      {/* On a pointer device the mock-up's one line: the time, the text (one line, whole in its tooltip) and the actions.
          On a phone the actions wrap under a two-line preview, at 44px targets. */}
      <div className="md:flex md:items-center md:gap-[var(--space-2)]">
        <div className="md:flex-none"><RowHeader row={row} clock={clock} /></div>
        <p data-testid="scheduled-preview" title={row.message} className="m-0 mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[length:var(--text-footnote)] text-[var(--text-primary)] md:mt-0 md:line-clamp-1 md:min-w-0 md:flex-1">{row.message}</p>
        {!sending && (
          <div className="-ml-[var(--space-3)] mt-1 flex flex-wrap items-center gap-x-1 md:ml-0 md:mt-0 md:-mr-2 md:flex-none">
            <RowButtons row={row} scheduled={scheduled} busy={busy} onEdit={() => setEditing(true)} run={run} />
          </div>
        )}
      </div>
      {failed && row.error && <p role="note" className="m-0 mt-0.5 break-words text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">{row.error}</p>}
      {error && error !== row.error && <p role="alert" className="m-0 mt-0.5 break-words text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">{error}</p>}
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

function EditorFooter({ when, picking, onSetPicking, picker, onCancel, onSave, canSave, busy }: {
  when: string
  picking: boolean
  onSetPicking: (open: boolean) => void
  /** The picker's body, drawn by the footer's own popover on a pointer device; touch has its sheet elsewhere. */
  picker: React.ReactNode
  onCancel: () => void
  onSave: () => void
  canSave: boolean
  busy: boolean
}) {
  const touch = isCoarsePointer()
  const whenButton = (
    <Button type="button" size="sm" variant="secondary" className="max-md:min-h-11" data-testid="scheduled-edit-when" aria-expanded={picking} aria-haspopup="dialog" onClick={touch ? () => onSetPicking(!picking) : undefined}>
      <Clock size={13} aria-hidden />
      {when}
    </Button>
  )
  return (
    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
      {touch ? whenButton : (
        // The app's popover, so the calendar is not cut off by the strip's own scroll.
        <Popover open={picking} onOpenChange={onSetPicking}>
          <PopoverTrigger asChild>{whenButton}</PopoverTrigger>
          <PopoverContent side="top" align="start" aria-label="Send time" data-testid="scheduled-edit-picker" className="max-h-[min(640px,calc(100dvh-96px))] w-[328px] max-w-[calc(100vw-16px)] overflow-y-auto p-3">
            {picker}
          </PopoverContent>
        </Popover>
      )}
      <span className="flex-1" />
      <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-edit-discard" disabled={busy} onClick={onCancel}>Discard</Button>
      <Button type="button" size="sm" className="max-md:min-h-11 max-md:min-w-11" data-testid="scheduled-edit-save" disabled={!canSave} onClick={onSave}>
        Save
      </Button>
    </div>
  )
}

/** The send time, through the shared picker: the app's popover on a pointer device (drawn by the footer), a sheet on touch (a
 *  calendar that tall would leave the thread no room above the composer). */
function EditorTimePicker({ sendAt, clock, onPick, onClose, sheet }: { sendAt: string; clock: () => Date; onPick: (iso: string) => void; onClose: () => void; sheet: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  usePickerArrows(ref)
  const picker = (
    <DateTimePicker
      value={sendAt}
      onCommit={(iso) => { if (iso) onPick(iso) }}
      onDone={onClose}
      onCancel={onClose}
      sheet={sheet}
      testPrefix="scheduled-edit"
      time
      presets
      confirmLabel="Set time"
      showWhen={false}
      now={clock}
    />
  )
  if (sheet) return <PickerSheet title="Send time" onClose={onClose} testId="scheduled-edit-picker">{picker}</PickerSheet>
  return <div ref={ref}>{picker}</div>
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
  useEffect(() => { onText(text) }, [text, onText])
  // The picker is taller than the strip's cap on a short pane: the strip scrolls, and the editor is kept in view as it opens.
  useEffect(() => { editor.current?.scrollIntoView?.({ block: 'nearest' }) }, [picking])

  const patch = editPatch(row, text, sendAt)
  const changed = Object.keys(patch).length > 0
  const save = () => (changed ? onSave(patch) : onCancel())
  return (
    <div ref={editor} data-testid="scheduled-editor" className="flex flex-col gap-[var(--space-2)]">
      <Textarea
        ref={area}
        aria-label="Message"
        data-testid="scheduled-edit-text"
        value={text}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={EditorKeys(onCancel, save, !!text.trim())}
        className="text-[16px] md:text-[length:var(--text-footnote)]"
      />
      <EditorFooter
        when={formatWhen(sendAt, clock())}
        picking={picking}
        onSetPicking={setPicking}
        picker={picking ? <EditorTimePicker sendAt={sendAt} clock={clock} onPick={setSendAt} onClose={() => setPicking(false)} sheet={false} /> : null}
        onCancel={onCancel}
        onSave={save}
        canSave={!busy && !!text.trim() && changed}
        busy={busy}
      />
      {picking && isCoarsePointer() && <EditorTimePicker sendAt={sendAt} clock={clock} onPick={setSendAt} onClose={() => setPicking(false)} sheet />}
      {error && <p role="alert" className="m-0 break-words text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">{error}</p>}
    </div>
  )
}
