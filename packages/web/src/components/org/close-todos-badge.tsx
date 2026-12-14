import type { Employee } from "@/lib/api"

/** Shown on an employee the operator has granted `closeTodos` in their YAML. The
 *  grant is YAML-only, so this is read-only: there is nothing here to toggle. */
export function CloseTodosBadge({ closeTodos }: { closeTodos: Employee["closeTodos"] }) {
  if (closeTodos !== true) return null
  return (
    <span
      data-testid="close-todos-badge"
      title="Granted closeTodos in its YAML: may move a Todo to done, with a reason"
      className="whitespace-nowrap rounded-full bg-warning-soft px-[var(--space-2)] text-[length:var(--text-caption1)] leading-6 font-[var(--weight-semibold)] text-warning-soft-foreground"
    >
      Can close Todos
    </span>
  )
}
