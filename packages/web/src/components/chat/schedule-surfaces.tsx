import { useEffect, useRef } from 'react'
import { DateTimePicker } from '@/routes/todos/pickers/date-time-picker'
import { PickerSheet, usePickerArrows } from '@/routes/todos/pickers/picker-shell'

/* What the composer opens for Schedule message, split out of chat-input so the calendar and the picker load the first time
 * one is opened rather than with every chat. Both draw on the app's own surfaces: the popover (pointer) is the app's
 * Popover, placed and layered by it, and the sheet (touch) is the picker sheet. The + menu that leads to the sheet is the
 * app's dropdown menu, built in chat-input beside the + button it hangs from. */

export type ScheduleSurface = 'popover' | 'sheet'

function ScheduleBody({ sheet, error, onPick, onClose }: { sheet: boolean; error: string | null; onPick: (at: string) => void; onClose: () => void }) {
  return (
    <>
      <p className="m-0 px-1 pb-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">Sent at the time you pick. If a reply is running then, it queues.</p>
      {error && <div role="alert" data-testid="schedule-error" className="mx-1 mb-1.5 rounded-[var(--radius-md)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[calc(12px*var(--text-scale))] leading-snug text-[var(--danger-soft-foreground)]">{error}</div>}
      <DateTimePicker
        value={null}
        onCommit={(at) => { if (at) onPick(at) }}
        onDone={() => {}}
        onCancel={onClose}
        sheet={sheet}
        testPrefix="schedule"
        time
        presets
        confirmLabel="Schedule"
      />
    </>
  )
}

/** The body of the popover the chevron opens: the quick times, the calendar and the time row. The caller's `PopoverContent`
 *  supplies the surface, its name and its close; `onPick` schedules, and the caller closes when that succeeds. */
export function SchedulePopoverBody({ error, onPick, onClose }: { error: string | null; onPick: (at: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  usePickerArrows(ref)
  // Opened from the keyboard, focus goes in (the first quick time), so Tab and the arrow keys work from there.
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[data-picker-row]')?.focus() }, [])
  return (
    <div ref={ref}>
      <header className="px-1 pb-0.5 text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">Schedule message</header>
      <ScheduleBody sheet={false} error={error} onPick={onPick} onClose={onClose} />
    </div>
  )
}

/** The picker as a sheet, from a long press on Send or the + menu. */
export function ScheduleSheet({ error, onPick, onClose }: { error: string | null; onPick: (at: string) => void; onClose: () => void }) {
  return (
    <PickerSheet title="Schedule message" onClose={onClose} testId="schedule-sheet">
      <ScheduleBody sheet error={error} onPick={onPick} onClose={onClose} />
    </PickerSheet>
  )
}
