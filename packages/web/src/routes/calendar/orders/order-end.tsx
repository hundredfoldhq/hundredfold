import { Repeat } from "@/components/ui/icon"
import type { WorkItemStatusWire } from "@/lib/api"
import { HIDDEN_END, type OrderEnd } from "@/lib/orders"
import { StatusCircle } from "@/routes/todos/state-glyph"

const MONO = { fontFamily: "var(--font-code)", letterSpacing: ".04em" } as const

/** One end of an order as a row names it: a repeat, a Todo, or one the reader may not open. */
export function OrderEndName({ end }: { end: OrderEnd | null }) {
  if (!end) return <span className="min-w-0 text-[var(--text-secondary)]">{HIDDEN_END}</span>
  return (
    <span className="flex min-w-0 items-center gap-[7px]">
      {end.type === "series"
        ? <Repeat size={13} aria-label="Repeating Todo" className="flex-none text-[var(--text-tertiary)]" />
        : (
          <>
            <StatusCircle status={end.status as WorkItemStatusWire} size={16} />
            <span className="whitespace-nowrap text-[11px] text-[var(--text-tertiary)]" style={MONO}>{end.id}</span>
          </>
        )}
      <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">{end.title}</span>
    </span>
  )
}
