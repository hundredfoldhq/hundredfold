import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ChevronUp, Queue } from '@/components/ui/icon'
import { InterruptGlyph } from './composer-parts'
import type { SendDelivery } from './send-delivery'

const LABEL: Record<SendDelivery, string> = { queue: 'Queue', now: 'Send now' }

/** The delivery segment of the send button: a rounded left end attached to Send that opens a short list of how the next message arrives while a
 *  turn runs (Queue waits for it, Send now cuts it off). The send button's own icon says which one is chosen. It has the same footprint as the
 *  schedule segment on the other side, and is hidden where that one is (a row under 220px). The composer renders it only while a turn runs. */
export function DeliverySelect({ value, onChange }: { value: SendDelivery; onChange: (next: SendDelivery) => void }) {
  return (
    // The composer card focuses the textarea on a press; the list is portalled but still a React child, so the press stops here.
    <span data-testid="delivery-select" className="hidden @min-[220px]/composer:inline-flex shrink-0 items-stretch" onPointerDown={(e) => e.stopPropagation()}>
      <Select value={value} onValueChange={(next) => onChange(next === 'now' ? 'now' : 'queue')}>
        <SelectTrigger
          aria-label="Delivery for the next message"
          className="h-11 w-11 md:h-[38px] md:w-[30px] pointer-coarse:w-11 min-w-0 cursor-pointer justify-center gap-0 rounded-l-full rounded-r-[6px] border-none bg-[var(--fill-primary)] p-0 text-[var(--text-secondary)] shadow-none transition-colors duration-200 hover:bg-[color-mix(in_oklab,var(--foreground)_14%,var(--fill-primary))] hover:text-[var(--text-primary)] aria-expanded:bg-[color-mix(in_oklab,var(--foreground)_14%,var(--fill-primary))] aria-expanded:text-[var(--text-primary)] [&>svg:last-child]:hidden"
        >
          {/* The chosen mode, read by assistive technology and tests; the Send button's icon is what a sighted user reads. */}
          <SelectValue className="sr-only" />
          <ChevronUp size={15} aria-hidden />
        </SelectTrigger>
        <SelectContent side="top" align="start">
          {(['queue', 'now'] as const).map((mode) => (
            <SelectItem key={mode} value={mode} textValue={LABEL[mode]}>
              <span className="flex items-center gap-2.5">
                <span className="flex w-6 shrink-0 items-center justify-center" aria-hidden>{mode === 'now' ? <InterruptGlyph size={18} /> : <Queue size={20} />}</span>
                {LABEL[mode]}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </span>
  )
}
