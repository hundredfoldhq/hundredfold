import { Clock } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import type { OpenDecisionWire } from "@/lib/decision-wire"

/** FR-026: where a Todo's status is shown with a decision open, it says whose move it is, in words. */
export function blockedStatusText(decision: Pick<OpenDecisionWire, "viewer"> | null | undefined): string | null {
  if (!decision) return null
  return decision.viewer.canAnswer ? "Blocked · Waiting on you" : "Blocked · Waiting on the operator"
}

/**
 * The compact form of a decision: the question and a state chip, with no options and no controls. The board
 * card and the Todo page draw it where a blocked Todo's reason goes; answering is the card's job.
 */
export function DecisionStatusRow({
  decision,
  lines = 2,
  className = "",
}: {
  decision: OpenDecisionWire
  /** How many lines of the question show before it is cut (a board card is a fixed grid). */
  lines?: 2 | 3
  className?: string
}) {
  return (
    <div data-testid={`decision-row-${decision.id}`} className={`flex min-w-0 flex-col items-start gap-1 ${className}`}>
      <Badge variant="warning" data-testid="decision-row-chip">
        <Clock aria-hidden size={12} />
        {blockedStatusText(decision)}
      </Badge>
      <p className={`min-w-0 max-w-full ${lines === 3 ? "line-clamp-3" : "line-clamp-2"} text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]`}>
        {decision.question}
      </p>
    </div>
  )
}
