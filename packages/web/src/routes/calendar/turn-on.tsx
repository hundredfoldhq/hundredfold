import { enableCalendar } from "@/lib/calendar-api"
import { Calendar } from "@/components/ui/icon"
import { useCalendarWrite } from "./use-calendar"
import { InlineMessage } from "@/components/ui/inline-message"

/** A calendar its owner has not turned on yet (call C18). */
export function TurnOn({ owner }: { owner: string | undefined }) {
  const write = useCalendarWrite()
  return (
    <div data-calendar-placeholder="turn-on" className="cal flex flex-col items-center gap-2 px-6 py-12 text-center">
      <Calendar aria-hidden className="size-6 text-[var(--text-secondary)]" />
      <p className="text-[15px] font-semibold">Your calendar is not turned on</p>
      <p className="max-w-[44ch] text-balance text-[13px] text-[var(--text-secondary)]">
        Turn it on to place work around your busy time. It starts with work hours you can change later.
      </p>
      <button type="button" disabled={write.pending} onClick={() => write.run(() => enableCalendar(owner))} className="cal-bt cal-bt--main mt-1 max-[700px]:!h-11">Turn on calendar</button>
      {write.error && <InlineMessage level="warning" role="alert" className="text-[12.5px] leading-[17px]">{write.error}</InlineMessage>}
    </div>
  )
}
