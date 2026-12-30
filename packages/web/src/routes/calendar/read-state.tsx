import { writeError } from "./use-calendar"
import { Banner } from "@/components/ui/banner"

/** Said over the hours, which stay, when the calendar could not be read. While it is being read nothing is said. */
export function ReadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <Banner level="warning" role="alert" className="mx-5 mb-2 flex-none" action={<button type="button" onClick={onRetry} className="cal-bt cal-bt--soft cal-bt--sm max-[700px]:!h-11">Try again</button>}>
      Couldn&apos;t load the calendar. {writeError(error)}
    </Banner>
  )
}
