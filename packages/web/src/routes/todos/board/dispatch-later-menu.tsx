import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu"
import DialogPopup from "@/components/ui/dialog-popup"
import type { WorkItemCompactWire } from "@/lib/api"
import { formatNight, formatClock, formatWhen, schedulePresets, scheduleRefusal } from "@/lib/schedule-time"
import { deadlineLimit } from "@/lib/todo-dates"
import { useTimeZone } from "@/hooks/use-time-zone"
import { DateTimePicker } from "../pickers/date-time-picker"
import { MENU_ITEM_CLASS } from "../sprints/sprint-card-menu"

/* "Dispatch later" in the board card's and the list row's menu: the Todo page's own choice (a time to start the Dispatcher at),
 * offered for a Todo still in the backlog. On a desktop it is a flyout of the picker's quick times (In 1 hour, This evening,
 * Tomorrow, Monday, Midnight, 1am) and "Pick date & time…", which opens the picker's calendar in a dialog; on a phone, with no hover
 * to open a flyout, the one row opens that dialog straight away, quick times first. A choice writes through the board's schedule
 * lane (use-board.ts), the same call the Todo page makes. */

export interface CardDispatchLater {
  schedule: (item: WorkItemCompactWire, at: string) => void
  /** A phone: the one row opens the dialog. */
  sheet: boolean
}

/** Only a Todo waiting in the backlog can be scheduled, and never one on a personal board (no employee takes it). */
export const dispatchLaterApplies = (item: WorkItemCompactWire): boolean => item.status === "backlog" && !item.personalBoard

const SUBMENU_CLASS = "w-[260px] rounded-[var(--radius-xl)] p-1.5"

export function DispatchLaterItems({ item, dispatchLater, onPick }: { item: WorkItemCompactWire; dispatchLater: CardDispatchLater; onPick: () => void }) {
  const zone = useTimeZone()
  if (!dispatchLaterApplies(item)) return null
  const armed = item.scheduledDispatch ? `Dispatches ${formatWhen(item.scheduledDispatch.at, new Date(), zone)}` : undefined
  if (dispatchLater.sheet) {
    return (
      <ContextMenuItem
        className={MENU_ITEM_CLASS}
        data-testid="board-card-dispatch-later"
        onSelect={onPick}
      >
        Dispatch later…
      </ContextMenuItem>
    )
  }
  const max = deadlineLimit(item, zone)
  const now = new Date()
  const presets = schedulePresets(now, zone).filter((preset) => !scheduleRefusal(preset.at, now, max))
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className={MENU_ITEM_CLASS} data-testid="board-card-dispatch-later" title={armed}>
        Dispatch later
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className={SUBMENU_CLASS} aria-label={`Dispatch ${item.id} later`} data-testid="board-card-dispatch-later-flyout">
        {presets.map((preset) => (
          <ContextMenuItem
            key={preset.id}
            className={MENU_ITEM_CLASS}
            data-testid={`board-card-dispatch-later-${preset.id}`}
            onSelect={() => dispatchLater.schedule(item, preset.at.toISOString())}
          >
            {preset.label}
            <span className="ml-auto pl-3 text-[11px] font-normal tabular-nums text-[var(--text-tertiary)]">
              {preset.id === "hour" ? formatClock(preset.at, zone) : preset.night ? formatNight(preset.at, zone) : formatWhen(preset.at.toISOString(), now, zone)}
            </span>
          </ContextMenuItem>
        ))}
        {presets.length > 0 && <ContextMenuSeparator />}
        <ContextMenuItem
          className={MENU_ITEM_CLASS}
          data-testid="board-card-dispatch-later-pick"
          onSelect={onPick}
        >
          Pick date &amp; time…
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

/** The picker's calendar, its time row and its quick times, in a dialog over the board. */
export function DispatchLaterDialog({ item, dispatchLater, onClose }: { item: WorkItemCompactWire; dispatchLater: CardDispatchLater; onClose: () => void }) {
  const zone = useTimeZone()
  return (
    <DialogPopup
      open
      onOpenChange={(next) => { if (!next) onClose() }}
      placement={dispatchLater.sheet ? "sheet-bottom" : "center"}
      aria-label={`Dispatch ${item.id} later`}
      data-testid="board-card-dispatch-later-dialog"
      className="max-h-[85dvh] w-[340px] max-w-[calc(100%-2rem)] gap-0 overflow-y-auto bg-overlay p-2 shadow-overlay sm:max-w-[340px]"
    >
      <DateTimePicker
        value={item.scheduledDispatch?.at ?? null}
        onCommit={(at) => { if (at) dispatchLater.schedule(item, at) }}
        onDone={onClose}
        onCancel={onClose}
        sheet={dispatchLater.sheet}
        testPrefix="card-dispatch"
        time
        presets
        zone={zone}
        confirmLabel="Dispatch"
        max={deadlineLimit(item, zone)}
      />
    </DialogPopup>
  )
}
