import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Clock, Send } from '@/components/ui/icon'
import type { SendDelivery } from './send-delivery'

const LABEL: Record<SendDelivery, string> = { queue: 'Queue', now: 'Send now' }

// The trigger gives width back before Send is pushed out: below the composer widths here it is an icon with no
// label or chevron. A row that also holds the voice control or the CLI keys has less to spare, so it needs more.
const LABELLED = '@min-[300px]/composer:inline'
const LABELLED_CROWDED = '@min-[380px]/composer:inline'
const CHEVRON = '[&>svg:last-child]:hidden @min-[300px]/composer:[&>svg:last-child]:block'
const CHEVRON_CROWDED = '[&>svg:last-child]:hidden @min-[380px]/composer:[&>svg:last-child]:block'

/** How the next message arrives while a turn is running: a compact select that opens a list above it, left of Send.
 *  The composer renders it only while a turn runs (queue waits for it, send-now cuts it off).
 *  `crowded`: the row holds other fixed controls, so the label waits for a wider composer. */
export function DeliverySelect({ value, onChange, crowded = false }: { value: SendDelivery; onChange: (next: SendDelivery) => void; crowded?: boolean }) {
  return (
    // The composer card focuses the textarea on a press; the list is portalled but still a React child, so the press stops here.
    <span data-testid="delivery-select" className="hidden @min-[160px]/composer:inline-flex shrink-0" onPointerDown={(e) => e.stopPropagation()}>
      <Select value={value} onValueChange={(next) => onChange(next === 'now' ? 'now' : 'queue')}>
        <SelectTrigger
          aria-label="Delivery for the next message"
          className={`h-11 md:h-[38px] min-w-11 md:min-w-[38px] w-auto cursor-pointer justify-center rounded-full border-none bg-[var(--surface)] px-[var(--space-2)] @min-[300px]/composer:px-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)] shadow-none hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] ${crowded ? CHEVRON_CROWDED : CHEVRON}`}
        >
          <span aria-hidden className={`flex ${crowded ? '@min-[380px]/composer:hidden' : '@min-[300px]/composer:hidden'}`}>
            {value === 'now' ? <Send size={16} /> : <Clock size={16} />}
          </span>
          <SelectValue className={`hidden ${crowded ? LABELLED_CROWDED : LABELLED}`} />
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
