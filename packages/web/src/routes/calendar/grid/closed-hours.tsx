import { resetOverride } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { RotateCcw } from "@/components/ui/icon"
import { Anchored } from "../detail/anchored"
import { dayLong } from "../time"
import { useCalendarWrite } from "../use-calendar"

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
          className="focus-outline absolute inset-x-0 bg-[repeating-linear-gradient(135deg,transparent,transparent_5px,var(--fill-secondary)_5px,var(--fill-secondary)_7px)] outline-none"
          style={style}
        />
      )}
    >
      {(close) => (
        <div className="flex flex-col gap-2.5" data-testid="closed-hours-detail">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">{dayLong(day)}</h3>
            <p className="text-[12px] text-[var(--text-secondary)]">An earlier change closed these hours. Nothing is placed in them.</p>
          </div>
          <Button variant="secondary" disabled={write.pending} onClick={() => write.run(() => resetOverride(owner, day), close)} className="w-full max-[700px]:!h-11">
            <RotateCcw aria-hidden />
            Reset to normal hours
          </Button>
          {write.error && <p role="alert" className="text-[12px] text-[var(--system-red)]">{write.error}</p>}
        </div>
      )}
    </Anchored>
  )
}
