import { writeError } from "./use-calendar"

/** Said over the hours, which stay, when the calendar could not be read. While it is being read nothing is said. */
export function ReadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="cal-said flex items-center gap-2">
      <p className="min-w-0 flex-1">Couldn&apos;t load the calendar. {writeError(error)}</p>
      <button type="button" onClick={onRetry} className="cal-bt cal-bt--soft cal-bt--sm max-[700px]:!h-11">Try again</button>
    </div>
  )
}
