import { useQuery } from "@tanstack/react-query"
import { DecisionCard } from "@/components/decisions/decision-card"
import { DecisionStatusRow } from "@/components/decisions/decision-status"
import { Button } from "@/components/ui/button"
import { useMember } from "@/hooks/use-principal"
import type { WorkItemCompactWire } from "@/lib/api"
import type { OpenDecisionWire } from "@/lib/decision-wire"
import { decisionsApi } from "@/lib/decisions-api"
import { publicWorkItemReference } from "@/lib/todos"
import { StatusCircle } from "./state-glyph"

/**
 * A waiting decision on the Needs-you list (FR-014, G2): the Todo's own card, in its Blocked group, with the
 * decision card inline as its body. There is one card, not a card in a card: the Todo's header is the first row and
 * the decision draws on the same ground, with no ground of its own.
 *
 * The compact Todo carries only the question and the reader's right to answer, so the options are read once from the
 * decision. A member has no read route for it: they get the question and state here, and the full card in the Todo's
 * thread, where the comment carries it.
 */
export function NeedsYouDecisionEntry({
  item,
  decision,
  idLine,
  onOpen,
}: {
  item: WorkItemCompactWire
  decision: OpenDecisionWire
  idLine: string
  onOpen: (id: string) => void
}) {
  const member = useMember() !== null
  const full = useQuery({
    queryKey: ["decision", decision.id],
    queryFn: () => decisionsApi.get(decision.id),
    enabled: !member,
    staleTime: 15_000,
  })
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
      data-needs-decision={decision.id}
      data-anchor-id={publicWorkItemReference(item.id) ?? undefined}
      className="mb-2.5 overflow-hidden rounded-[var(--radius-xl)] bg-[var(--bg-secondary)] shadow-[var(--shadow-card)]"
    >
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        className="focus-outline flex w-full items-start gap-3 border-b border-[var(--separator)] px-4 py-3 text-left outline-none max-[700px]:min-h-11"
      >
        <StatusCircle status={item.status} size={24} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold leading-[1.35] text-[var(--text-primary)]">{item.title}</span>
          {idLine && (
            <span className="block truncate text-[11px] tracking-[.04em] text-[var(--text-tertiary)]" style={{ fontFamily: "var(--font-code)" }}>
              {idLine}
            </span>
          )}
        </span>
      </button>
      {full.data ? (
        <DecisionCard decision={full.data} surface="needs-you" bare headingLevel={3} footer={openTodo} />
      ) : (
        <div className="flex flex-col items-start gap-2 p-4">
          <DecisionStatusRow decision={decision} lines={3} />
          {(member || full.isError) && openTodo}
        </div>
      )}
    </div>
  )
}
