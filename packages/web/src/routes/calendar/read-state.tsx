import { Button } from "@/components/ui/button"
import { writeError } from "./use-calendar"

/** While a read is on its way, or after it failed. */
export function ReadState({ failed, error, onRetry }: { failed: boolean; error: unknown; onRetry: () => void }) {
  if (!failed) return <p role="status" className="p-4 text-[13px] text-[var(--text-secondary)]">Loading the calendar…</p>
  return (
    <div role="alert" className="flex flex-col items-center gap-2 p-6 text-center text-[13px] text-[var(--text-primary)]">
      <p>Couldn&apos;t load the calendar. {writeError(error)}</p>
      <Button variant="secondary" onClick={onRetry} className="max-[700px]:!h-11">Try again</Button>
    </div>
  )
}
