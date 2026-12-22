import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { disableCalendar, enableCalendar } from "@/lib/google-calendar-api"
import { refreshCalendar } from "@/routes/calendar/use-calendar"
import { CalendarDialog } from "@/routes/calendar/editors/calendar-dialog"
import { FieldBlock, Section } from "../shared"
import { isPhone } from "./is-phone"
import type { GoogleCalendarActions } from "./use-google-calendar"

/** Turning one's own calendar off. It deletes nothing, so what there is to confirm is what stops until it is on again. */
function TurnOff({ busy, error, onTurnOff }: { busy: boolean; error?: string; onTurnOff: () => Promise<boolean> }) {
  const [open, setOpen] = useState<{ sheet: boolean } | null>(null)
  const [failed, setFailed] = useState(false)

  async function turnOff() {
    setFailed(false)
    if (await onTurnOff()) setOpen(null)
    else setFailed(true)
  }

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          setFailed(false)
          setOpen({ sheet: isPhone() })
        }}
      >
        Turn calendar off
      </Button>
      {open && (
        <CalendarDialog title="Turn calendar off" sheet={open.sheet} onClose={() => setOpen(null)}>
          <p className="text-[13px] text-[var(--text-secondary)]">
            Nothing is deleted. Your events, blocked time, Todos and settings are kept, and what is already in Google Calendar stays there.
          </p>
          <div className="text-[13px] text-[var(--text-secondary)]">
            <p>Until you turn it on again:</p>
            <ul className="list-disc pl-5">
              <li>No work is planned or moved, and Google Calendar is not synced.</li>
              <li>No scheduler runs start, and one already going can change nothing.</li>
              <li>Repeating Todos are not made. One already made and set to start an agent still starts.</li>
              <li>No reminders or deadline warnings are sent.</li>
              <li>Agents cannot add or move anything on it.</li>
            </ul>
          </div>
          <p className="text-[13px] text-[var(--text-secondary)]">Text in the config file box that you have not saved is lost.</p>
          {failed && error && <p role="alert" className="text-[13px] text-[var(--danger-soft-foreground)]">{error}</p>}
          <div className="flex justify-end gap-2 max-[700px]:flex-col-reverse">
            <Button variant="secondary" onClick={() => setOpen(null)} className="max-[700px]:w-full">Cancel</Button>
            <Button variant="destructive-soft" disabled={busy} onClick={() => void turnOff()} className="max-[700px]:w-full">Turn off</Button>
          </div>
        </CalendarDialog>
      )}
    </>
  )
}

/** The calendar's own switch: on or off, and the button for the other. */
export function YourCalendar({ enabled, actions, error }: { enabled: boolean; actions: GoogleCalendarActions; error?: string }) {
  const qc = useQueryClient()
  // The calendar may be open in another tab, which reads nothing again unless it is told to.
  async function switchBy(change: () => Promise<unknown>) {
    const done = await actions.run(change)
    if (done) await refreshCalendar(qc)
    return done
  }

  return (
    <Section title="Your calendar">
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {enabled ? "Your calendar is on." : "Your calendar is off: nothing is planned on it and Google is not synced."}
        </p>
        <div>
          {enabled
            ? <TurnOff busy={actions.busy} error={error} onTurnOff={() => switchBy(disableCalendar)} />
            : <Button disabled={actions.busy} onClick={() => void switchBy(enableCalendar)}>Turn calendar on</Button>}
        </div>
      </FieldBlock>
    </Section>
  )
}
