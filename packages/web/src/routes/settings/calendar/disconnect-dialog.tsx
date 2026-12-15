import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ToggleSwitch } from "@/components/ui/toggle-switch"
import { disconnectGoogle } from "@/lib/google-calendar-api"
import type { GoogleCalendarActions } from "./use-google-calendar"

/** Disconnecting, with the one choice it has: whether Hundredfold's calendar goes from Google too (FR-065). */
export function Disconnect({ actions }: { actions: GoogleCalendarActions }) {
  const [open, setOpen] = useState(false)
  const [deleteCalendar, setDeleteCalendar] = useState(false)

  async function disconnect() {
    if (await actions.run(() => disconnectGoogle(deleteCalendar))) setOpen(false)
  }

  return (
    <>
      <Button
        variant="ghost"
        className="text-[var(--danger-soft-foreground)] [--button-bg:var(--danger-soft)] [--button-bg-hover:var(--danger-soft-hover)]"
        onClick={() => {
          setDeleteCalendar(false)
          setOpen(true)
        }}
      >
        Disconnect
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect Google Calendar</DialogTitle>
            <DialogDescription>
              Hundredfold stops reading and writing. The meetings it read, and their links to Todos, are removed here.
              The Todos stay.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-[var(--space-3)]">
            <span className="text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
              Also delete the Hundredfold calendar from Google
            </span>
            <ToggleSwitch checked={deleteCalendar} onChange={setDeleteCalendar} label="Also delete the Hundredfold calendar from Google" />
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="destructive-soft" disabled={actions.busy} onClick={() => void disconnect()}>Disconnect</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
