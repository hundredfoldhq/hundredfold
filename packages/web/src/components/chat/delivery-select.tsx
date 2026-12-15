import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { SendDelivery } from './send-delivery'

const LABEL: Record<SendDelivery, string> = { queue: 'Queue', now: 'Send now' }

/** How the next message arrives while a turn is running: a compact select that opens a list above it, left of Send.
 *  The composer renders it only while a turn runs (queue waits for it, send-now cuts it off). */
export function DeliverySelect({ value, onChange }: { value: SendDelivery; onChange: (next: SendDelivery) => void }) {
  return (
    // The composer card focuses the textarea on a press; the list is portalled but still a React child, so the press stops here.
    <span data-testid="delivery-select" className="inline-flex shrink-0" onPointerDown={(e) => e.stopPropagation()}>
      <Select value={value} onValueChange={(next) => onChange(next === 'now' ? 'now' : 'queue')}>
        <SelectTrigger
          aria-label="Delivery for the next message"
          className="h-11 md:h-[38px] w-auto cursor-pointer rounded-full border-none bg-[var(--surface)] px-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)] shadow-none hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent side="top" align="end">
          {(['queue', 'now'] as const).map((mode) => (
            <SelectItem key={mode} value={mode} textValue={LABEL[mode]}>
              {LABEL[mode]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  )
}
