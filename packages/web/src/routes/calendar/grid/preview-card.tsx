import type { SeriesWire } from "@/lib/calendar-api"
import { useEditor } from "../editors/editor-host"
import { SeriesEditor } from "../series/series-editor"
import { todayIn } from "../time"
import { useSeries } from "../use-series"
import { useToday } from "../use-calendar"

/** Opening a preview opens its repeat: that is all there is to it, as it is not a Todo (no number, drag or Done). */
export function useOpenRepeat(owner: string | undefined, sheet: boolean, seriesId: string, anchor: React.RefObject<Element | null>) {
  const editor = useEditor(anchor)
  const series: SeriesWire | undefined = useSeries(owner).data?.find((one) => one.id === seriesId)
  const { zone, now } = useToday()
  const open = () => {
    if (series) editor.open((close) => <SeriesEditor series={series} day={todayIn(zone, now)} owner={owner} sheet={sheet} onClose={close} />)
  }
  return { open, disabled: !series }
}
