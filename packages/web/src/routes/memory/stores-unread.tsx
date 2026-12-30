/* Said wherever store names or choices are wanted and the stores could not be read. */
import { Button } from "@/components/ui/button"

export function StoresUnread({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <div className="mem-fld">
      <p className="mem-error" role="alert">The stores could not be read.</p>
      <Button variant="secondary" aria-disabled={retrying || undefined} onClick={() => { if (!retrying) onRetry() }}>
        {retrying ? "Trying again…" : "Try again"}
      </Button>
    </div>
  )
}
