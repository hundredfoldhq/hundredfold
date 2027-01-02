import { Button } from "@/components/ui/button"
import { InlineMessage } from "@/components/ui/inline-message"
/** `Not delivered · Retry`, right-aligned under the bubble that failed. `reason` is the transport error, kept out of the
 *  copy but reachable rather than discarded. */
export function SendFailureRow({ reason, onRetry }: { reason?: string; onRetry?: () => void }) {
  return (
    <div className="send-failure-row mt-0.5 flex items-center gap-1 px-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]" title={reason}>
      <InlineMessage level="error" size="caption" as="span">Not delivered</InlineMessage>
      <span aria-hidden="true">·</span>
      <Button type="button" variant="ghost" size="xs" onClick={onRetry} disabled={!onRetry} className="text-[var(--danger-soft-foreground)] pointer-coarse:h-11 pointer-coarse:min-w-11">Retry</Button>
    </div>
  )
}
