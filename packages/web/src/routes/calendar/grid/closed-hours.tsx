import { resetOverride } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { RotateCcw } from "@/components/ui/icon"
import { Anchored } from "../detail/anchored"
import { dayLong } from "../time"
import { useCalendarWrite } from "../use-calendar"
import { InlineMessage } from "@/components/ui/inline-message"

/** Hatching is blocked time. This is hours an older day change closed (start later, stop early, block): hatched, so it can
 *  be selected, and it offers to put the day back as it was. The app no longer makes these. */
export function ClosedHours({ day, owner, sheet, style }: { day: string; owner: string | undefined; sheet: boolean; style: React.CSSProperties }) {
  const write = useCalendarWrite()
  const label = `Hours closed on ${dayLong(day)} by an earlier change`
  return (
    <Anchored
      sheet={sheet}
      label={label}
      trigger={(
        <button
          type="button"
          aria-label={label}
          data-cal-item=""
          data-testid="closed-hours"
          className="cal-closed"
          style={style}
        />
      )}
    >
      {(close) => (
        <div className="cal cal-pop" data-testid="closed-hours-detail">
          <div className="min-w-0">
            <h3 className="text-[16px] font-semibold">{dayLong(day)}</h3>
            <p className="cal-said2">An earlier change closed these hours. Nothing is placed in them.</p>
          </div>
          <Button variant="secondary" disabled={write.pending} onClick={() => write.run(() => resetOverride(owner, day), close)} className="w-full max-[700px]:!h-11">
            <RotateCcw aria-hidden />
            Reset to normal hours
          </Button>
          {write.error && <InlineMessage level="warning" role="alert" className="leading-[17px] text-[12.5px]">{write.error}</InlineMessage>}
        </div>
      )}
    </Anchored>
  )
}
