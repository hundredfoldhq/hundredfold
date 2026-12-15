import { enableCalendar } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/icon"
import { useCalendarWrite } from "./use-calendar"

/** A calendar its owner has not turned on yet (call C18). */
export function TurnOn({ owner }: { owner: string | undefined }) {
  const write = useCalendarWrite()
  return (
    <div data-calendar-placeholder="turn-on" className="flex flex-col items-center gap-2 rounded-[var(--radius-lg)] bg-surface-secondary px-4 py-10 text-center">
      <Calendar aria-hidden className="size-6 text-[var(--text-secondary)]" />
      <p className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Your calendar is not turned on</p>
      <p className="max-w-[44ch] text-balance text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
        Turn it on to place work around your busy time. It starts with work hours you can change later.
      </p>
      <Button disabled={write.pending} onClick={() => write.run(() => enableCalendar(owner))} className="max-[700px]:!h-11">Turn on calendar</Button>
      {write.error && <p role="alert" className="text-[12.5px] text-[var(--system-red)]">{write.error}</p>}
    </div>
  )
}
