import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ToggleSwitch } from "@/components/ui/toggle-switch"
import { disconnectGoogle } from "@/lib/google-calendar-api"
import { CalendarDialog } from "@/routes/calendar/editors/calendar-dialog"
import { isPhone } from "./is-phone"
import type { GoogleCalendarActions } from "./use-google-calendar"

/** Disconnecting, with the one choice it has: whether Hundredfold's calendar goes from Google too (FR-065). */
export function Disconnect({ actions }: { actions: GoogleCalendarActions }) {
  const [open, setOpen] = useState<{ sheet: boolean } | null>(null)
  const [deleteCalendar, setDeleteCalendar] = useState(false)

  async function disconnect() {
    if (await actions.run(() => disconnectGoogle(deleteCalendar))) setOpen(null)
  }

  return (
    <>
      <Button
        variant="ghost"
        className="text-[var(--danger-soft-foreground)] [--button-bg:var(--danger-soft)] [--button-bg-hover:var(--danger-soft-hover)]"
        onClick={() => {
          setDeleteCalendar(false)
          setOpen({ sheet: isPhone() })
        }}
      >
        Disconnect
      </Button>
      {open && (
        <CalendarDialog title="Disconnect Google Calendar" sheet={open.sheet} onClose={() => setOpen(null)}>
          <p className="text-[13px] text-[var(--text-secondary)]">
            Hundredfold stops reading and writing. The meetings it read, and their links to Todos, are removed here.
            The Todos stay.
          </p>
          <div className="flex items-center justify-between gap-[var(--space-3)]">
            <span className="text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
              Also delete the Hundredfold calendar from Google
            </span>
            <ToggleSwitch checked={deleteCalendar} onChange={setDeleteCalendar} label="Also delete the Hundredfold calendar from Google" />
          </div>
          <div className="flex justify-end gap-2 max-[700px]:flex-col-reverse">
            <Button variant="secondary" onClick={() => setOpen(null)} className="max-[700px]:w-full">Cancel</Button>
            <Button variant="destructive-soft" disabled={actions.busy} onClick={() => void disconnect()} className="max-[700px]:w-full">Disconnect</Button>
          </div>
        </CalendarDialog>
      )}
    </>
  )
}
