import { useEffect, useState } from 'react'
import { CHAT_COMPOSER_MEASURE } from './chat-composer-presentation'
import { InlineMessage } from '@/components/ui/inline-message'

/* The strip above the composer while messages are parked: how many, and the
 * one action that sends them all now, in order. A failed force-send says so
 * here, in the slot the count already owns.
 *
 * The floating composer pulls itself up over the end of whatever sits above it
 * (--composer-overlap), so the strip carries the same margin below it to stay
 * clear, and stacks over the composer's top scrim. */

interface QueuedBarProps {
  count: number
  onSendAllNow: () => Promise<void>
}

export function QueuedBar({ count, onSendAllNow }: QueuedBarProps) {
  const [error, setError] = useState<string | null>(null)
  // The bar stays mounted while hidden: an old failure must not greet the next queue.
  useEffect(() => { if (count === 0) setError(null) }, [count])
  if (count === 0) return null
  return (
    <div className="relative z-[12] mb-[var(--composer-overlap,0px)] shrink-0" data-queued-bar>
      <div className={`flex items-center justify-between gap-[var(--space-3)] py-[var(--space-2)] ${CHAT_COMPOSER_MEASURE}`}>
        {error
          ? <InlineMessage level="error" size="caption" as="span">{error}</InlineMessage>
          : <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{`${count} queued, sending after this reply in order`}</span>}
        <button
          type="button"
          onClick={() => {
            setError(null)
            void onSendAllNow().catch(() => setError('Could not send them now, try again'))
          }}
          className="h-7 shrink-0 cursor-pointer rounded-full border-none bg-[var(--accent)] px-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--accent-contrast)]"
        >
          Send all now
        </button>
      </div>
    </div>
  )
}
