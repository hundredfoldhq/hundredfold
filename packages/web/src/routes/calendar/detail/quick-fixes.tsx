import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { applyDeadlineFix, getDeadlineFixes, type FixesWire, type FixWire } from "@/lib/calendar-api"
import { ArrowUp, Ban, CalendarDays, Pencil, ShieldCheck, type IconComponent } from "@/components/ui/icon"
import { useTimeZone } from "@/hooks/use-time-zone"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { invalidateTodoCaches } from "@/routes/todos/todo-edit-request"
import { todoWriteScope } from "@/routes/todos/task-page/todo-write-queue"
import { DEADLINE_STATE, fixLabel, fixOutcome } from "../labels"
import { writeError } from "../use-calendar"
import { InlineMessage } from "@/components/ui/inline-message"

const ICONS: Record<FixWire["kind"], IconComponent> = {
  move_deadline: CalendarDays,
  raise_priority: ArrowUp,
  make_hard: ShieldCheck,
  shorten_estimate: Pencil,
  free_block: Ban,
}

export const fixesKey = (todoId: string) => ["work-item", todoId, "deadline-fixes"] as const

function useFixes(todoId: string) {
  const qc = useQueryClient()
  const [result, setResult] = useState<string | null>(null)
  const read = useQuery({ queryKey: fixesKey(todoId), queryFn: () => getDeadlineFixes(todoId), ...TODO_QUERY_FRESHNESS })
  const apply = useMutation({
    // A fix writes the Todo, so it waits its turn with the Todo's other writes.
    scope: todoWriteScope(todoId),
    mutationFn: (fix: FixWire) => applyDeadlineFix(todoId, fix),
    onMutate: () => setResult(null),
    onSuccess: (now: FixesWire) => {
      qc.setQueryData(fixesKey(todoId), now)
      setResult(`Applied. Now: ${now.deadlineState ? DEADLINE_STATE[now.deadlineState] : "no deadline"}`)
    },
    onError: (cause) => {
      setResult(writeError(cause))
      // Refused: what the list offers may no longer be so. The Todo's own refresh below does not reach it.
      void qc.invalidateQueries({ queryKey: fixesKey(todoId) })
    },
    onSettled: () => invalidateTodoCaches(qc, todoId),
  })
  return { read, apply, result }
}

function FixButton({ fix, quickest, disabled, onApply }: { fix: FixWire; quickest: boolean; disabled: boolean; onApply: () => void }) {
  const zone = useTimeZone()
  const Icon = ICONS[fix.kind]
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onApply}
      className="focus-outline flex min-h-11 w-full items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--separator)] px-2.5 py-1 text-left outline-none hover:bg-[var(--fill-tertiary)] disabled:opacity-50"
    >
      <Icon size={15} aria-hidden className="flex-none text-[var(--text-secondary)]" />
      <span className="flex min-w-0 flex-col">
        <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">{fixLabel(fix, zone)}</span>
        <span className="text-[11.5px] text-[var(--text-secondary)]">{fixOutcome(fix)}{quickest && " · Quickest"}</span>
      </span>
    </button>
  )
}

/** The placer's ways out of a deadline at risk (FR-033). Choosing one applies it and says where that left it. `allow` leaves
 *  out those this person may not take. */
export function QuickFixes({ todoId, allow = () => true }: { todoId: string; allow?: (fix: FixWire) => boolean }) {
  const { read, apply, result } = useFixes(todoId)
  const fixes = (read.data?.fixes ?? []).filter(allow)
  const quickest = fixes.findIndex((fix) => fix.state === "on_track")
  if (read.isError) return <InlineMessage level="warning" role="alert" className="text-[12px]">Couldn&apos;t load the quick fixes</InlineMessage>
  return (
    <div className="flex flex-col gap-1.5" data-testid="quick-fixes">
      {fixes.length > 0 && <p className="text-[11.5px] font-semibold text-[var(--text-secondary)]">Quick fixes</p>}
      {fixes.map((fix, index) => (
        <FixButton key={`${fix.kind}:${fix.blockId ?? fix.busyId ?? ""}`} fix={fix} quickest={index === quickest} disabled={apply.isPending} onApply={() => apply.mutate(fix)} />
      ))}
      {result && <InlineMessage level="info" className="text-[12px]">{result}</InlineMessage>}
    </div>
  )
}
