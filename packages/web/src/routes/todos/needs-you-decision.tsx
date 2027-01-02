import { useMemo } from "react"
import { THREAD_CARD_FOCUS, ThreadCardBand, threadCardClass } from "@/components/chat/thread-card-frame"
import { DecisionCard } from "@/components/decisions/decision-card"
import { DecisionStatusRow } from "@/components/decisions/decision-status"
import { Button } from "@/components/ui/button"
import type { WorkItemCompactWire } from "@/lib/api"
import { parseDecisionWire } from "@/lib/decision-wire"
import { publicWorkItemReference } from "@/lib/todos"
import { StatusCircle } from "./state-glyph"

/** An entry's first row, on the card's band: the Todo's state, title and id line, which opens the Todo. */
export function EntryHeader({ item, idLine, onOpen }: { item: WorkItemCompactWire; idLine: string; onOpen: (id: string) => void }) {
  return (
    <ThreadCardBand className="p-0!">
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        className={`flex min-h-11 w-full min-w-0 cursor-pointer items-start gap-3 border-none bg-transparent px-3.5 py-2.5 text-left font-[inherit] ${THREAD_CARD_FOCUS}`}
      >
        <StatusCircle status={item.status} size={24} />
        <span className="min-w-0 flex-1">
          <span className="block text-[length:var(--text-body)] font-[var(--weight-semibold)] leading-6 text-[var(--text-primary)] [overflow-wrap:anywhere]">{item.title}</span>
          {idLine && (
            <span className="block text-[length:var(--text-caption1)] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{idLine}</span>
          )}
        </span>
      </button>
    </ThreadCardBand>
  )
}

/**
 * A waiting decision on the Needs-you list (FR-014, G2): the Todo's own card, in its Blocked group, with the
 * decision card inline as its body. There is one card, not a card in a card: the Todo's header is the first row and
 * the decision draws on the same ground, with no ground of its own.
 *
 * The Todo carries the whole decision (`openDecision`), so the card needs no second read, for the operator and for a
 * member alike; what each may do is the decision's own `viewer`.
 */
export function NeedsYouDecisionEntry({
  item,
  idLine,
  onOpen,
}: {
  item: WorkItemCompactWire
  idLine: string
  onOpen: (id: string) => void
}) {
  const raw = item.openDecision
  // One parsed object per wire object, so the card tells a newer list from its own state.
  const decision = useMemo(() => parseDecisionWire(raw), [raw])
  const openTodo = (
    <Button
      variant="ghost"
      size="sm"
      data-testid="needs-open"
      onClick={() => onOpen(item.id)}
      className="focus-outline whitespace-nowrap max-[700px]:min-h-11"
    >
      Open Todo
    </Button>
  )
  return (
    <div
      data-testid="needs-item"
      data-needs-decision={raw?.id}
      data-anchor-id={publicWorkItemReference(item.id) ?? undefined}
      className={`mb-2.5 ${threadCardClass()}`}
    >
      <EntryHeader item={item} idLine={idLine} onOpen={onOpen} />
      {decision ? (
        <DecisionCard decision={decision} surface="needs-you" bare headingLevel={3} footer={openTodo} />
      ) : (
        // A decision the card cannot read still says whose move it is, from what is there.
        <div className="flex flex-col items-start gap-2 p-4">
          {raw && <DecisionStatusRow decision={raw} />}
          {openTodo}
        </div>
      )}
    </div>
  )
}
