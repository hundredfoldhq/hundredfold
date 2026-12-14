import { DateTimePicker } from '@/routes/todos/pickers/date-time-picker'
import { PickerDropUp, PickerRow, PickerSheet } from '@/routes/todos/pickers/picker-shell'

/* What the composer opens for Schedule message, split out of chat-input so the calendar and the picker shells load the
 * first time one is opened rather than with every chat: the popover above the chevron (pointer), the sheet (touch),
 * and the + menu that leads to it. */

export type ScheduleSurface = 'popover' | 'sheet'

function ScheduleBody({ sheet, error, onPick }: { sheet: boolean; error: string | null; onPick: (at: string) => void }) {
  return (
    <>
      {error && <div role="alert" data-testid="schedule-error" className="mx-1 mb-1.5 rounded-[var(--radius-md)] bg-[color-mix(in_srgb,var(--system-red)_12%,transparent)] px-2.5 py-1.5 text-[calc(12px*var(--text-scale))] leading-snug text-[var(--system-red)]">{error}</div>}
      <DateTimePicker
        value={null}
        onCommit={(at) => { if (at) onPick(at) }}
        onDone={() => {}}
        sheet={sheet}
        testPrefix="schedule"
        time
        presets
        confirmLabel="Schedule"
      />
    </>
  )
}

/** The picker, as a popover above the composer or a sheet. `onPick` schedules; the caller closes it when that succeeds. */
export function ScheduleSurfaceView({ surface, error, onPick, onClose }: {
  surface: ScheduleSurface
  error: string | null
  onPick: (at: string) => void
  onClose: () => void
}) {
  if (surface === 'sheet') {
    return (
      <PickerSheet title="Schedule message" onClose={onClose} testId="schedule-sheet">
        <ScheduleBody sheet error={error} onPick={onPick} />
      </PickerSheet>
    )
  }
  return (
    <PickerDropUp label="Schedule message" onClose={onClose} testId="schedule-popover" className="right-3 lg:right-8">
      <ScheduleBody sheet={false} error={error} onPick={onPick} />
    </PickerDropUp>
  )
}

/** On touch, + leads to attaching or scheduling. Schedule is held until there is a draft, and says so. */
export function PlusMenu({ canSchedule, hint = 'Write a message first', onAttach, onSchedule, onClose }: {
  canSchedule: boolean
  /** Why Schedule is held. */
  hint?: string
  onAttach: () => void
  onSchedule: () => void
  onClose: () => void
}) {
  return (
    <PickerDropUp label="Composer actions" onClose={onClose} testId="plus-menu" className="left-3 lg:left-8" width={248}>
      <PickerRow sheet label="Attach file" onSelect={onAttach} testId="plus-menu-attach" />
      <PickerRow
        sheet
        label="Schedule message…"
        sub={canSchedule ? undefined : hint}
        disabled={!canSchedule}
        reason={hint}
        onSelect={onSchedule}
        testId="plus-menu-schedule"
      />
    </PickerDropUp>
  )
}
