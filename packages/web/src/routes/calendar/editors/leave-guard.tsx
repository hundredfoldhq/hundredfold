import { useContext, useEffect } from "react"
import { UNSAFE_DataRouterContext, useBlocker } from "react-router-dom"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

/* The calendar page is left from an editor that somebody has changed: ask first, as what was typed goes with the page. Stay is
 * the first answer and the one the focus is in. Nothing else leaves it: other days, another week or view, a filter and the
 * lists keep the page where it is, and so keep the editor. Closing or reloading the tab is the browser's own question. */

/** The calendar's address. Anything under it is still the calendar. */
const CALENDAR_PATH = "/calendar"
const onCalendar = (path: string) => path === CALENDAR_PATH || path.startsWith(`${CALENDAR_PATH}/`)

function Asking({ changed }: { changed: () => boolean }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    changed() && onCalendar(currentLocation.pathname) && !onCalendar(nextLocation.pathname))
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!changed()) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [changed])
  if (blocker.state !== "blocked") return null
  return (
    <Dialog open onOpenChange={(open) => { if (!open) blocker.reset() }}>
      <DialogContent className="cal max-w-[380px]" role="alertdialog" dismissable={false} showCloseButton={false}>
        <DialogTitle className="text-[16px]">Leave the calendar?</DialogTitle>
        <DialogDescription>What you changed in the open form has not been saved, and goes if you leave.</DialogDescription>
        <div className="cal-form__f">
          <button type="button" onClick={() => blocker.reset()} className="cal-bt cal-bt--main max-[700px]:!h-11 max-[700px]:!rounded-[22px] max-[700px]:!px-4">Stay</button>
          <button type="button" onClick={() => blocker.proceed()} className="cal-bt cal-bt--soft max-[700px]:!h-11 max-[700px]:!rounded-[22px] max-[700px]:!px-4">Leave</button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Where there is no data router (a test, a page drawn on its own) nothing is asked, as nothing can be held back. */
export function LeaveGuard({ changed }: { changed: () => boolean }) {
  return useContext(UNSAFE_DataRouterContext) ? <Asking changed={changed} /> : null
}
