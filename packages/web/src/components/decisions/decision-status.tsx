import { Clock } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import type { DecisionWire } from "@/lib/decision-wire"

/** FR-026: where a Todo's status is shown with a decision open, it says whose move it is, in words. */
export function blockedStatusText(decision: Pick<DecisionWire, "viewer"> | null | undefined): string | null {
  if (!decision) return null
  return decision.viewer?.canAnswer ? "Blocked · Waiting on you" : "Blocked · Waiting on the operator"
}

/**
 * The compact form of a decision: the question and a state chip, with no options and no controls. The board
 * card and the Todo page draw it where a blocked Todo's reason goes; answering is the card's job.
 */
export function DecisionStatusRow({
  decision,
  chip = true,
  clamp = false,
  className = "",
}: {
  decision: DecisionWire
  /** A board card is a fixed grid, so it cuts the question at three lines; the whole of it is the tooltip and the Todo page. */
  clamp?: boolean
  /** Off where the status line above already says it in the same words (the Todo page's Status row). */
  chip?: boolean
  className?: string
}) {
  return (
    <div data-testid={`decision-row-${decision.id}`} className={`flex min-w-0 flex-col items-start gap-1 ${className}`}>
      {chip && (
        <Badge variant="warning" data-testid="decision-row-chip" className="h-auto min-h-5 max-w-full whitespace-normal py-0.5 text-left">
          <Clock aria-hidden size={12} />
          {blockedStatusText(decision)}
        </Badge>
      )}
      <p
        title={clamp ? decision.question : undefined}
        data-clamped={clamp ? "true" : undefined}
        className={`min-w-0 max-w-full ${clamp ? "line-clamp-3" : ""} text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]`}
      >
        {decision.question}
      </p>
    </div>
  )
}
