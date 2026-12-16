import { useState } from "react"
import type { PreviewWire, SeriesWire } from "@/lib/calendar-api"
import { Repeat } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import { SeriesEditor } from "../series/series-editor"
import { todayIn } from "../time"
import { useSeries } from "../use-series"
import { useToday } from "../use-calendar"
import { PREVIEW_SUB, previewTitle } from "./card-text"

/** Opening a preview opens its repeat: that is all there is to it, as it is not a Todo (no number, drag or Done). */
export function useOpenRepeat(owner: string | undefined, sheet: boolean, seriesId: string) {
  const [editing, setEditing] = useState(false)
  const series: SeriesWire | undefined = useSeries(owner).data?.find((one) => one.id === seriesId)
  const { zone, now } = useToday()
  const editor = editing && series
    ? <SeriesEditor series={series} day={todayIn(zone, now)} owner={owner} sheet={sheet} onClose={() => setEditing(false)} />
    : null
  return { open: () => setEditing(true), disabled: !series, editor }
}

/**
 * A repeat with no set time, on its day: a dashed line and no hour, since it takes none. It is not a deadline, so it never
 * sits under Due. Its name says what it is, for a screen reader as for an eye.
 */
export function AnyTimeLine({ preview, owner, sheet, className }: { preview: PreviewWire; owner: string | undefined; sheet: boolean; className?: string }) {
  const { open, disabled, editor } = useOpenRepeat(owner, sheet, preview.seriesId)
  const label = [previewTitle(preview), PREVIEW_SUB, "any time"].join(", ")
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        data-testid="any-time-line"
        disabled={disabled}
        onClick={open}
        className={cn(
          "focus-outline flex w-full min-w-0 items-center gap-1 rounded-[var(--radius-sm)] border border-dashed border-[color-mix(in_oklab,var(--accent)_55%,transparent)] bg-[var(--bg)] px-2 py-0.5 text-left text-[12px] text-[var(--text-primary)] outline-none max-[700px]:min-h-11",
          className,
        )}
      >
        <Repeat size={11} aria-hidden className="flex-none text-[var(--text-secondary)]" />
        <span className="truncate">{previewTitle(preview)}</span>
      </button>
      {editor}
    </>
  )
}
