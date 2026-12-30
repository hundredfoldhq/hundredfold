import type { AtRiskWire } from "@/lib/calendar-api"
import type { OrderEnd } from "@/lib/orders"

/* What At risk lists, which its count in the sidebar counts too. */

const RANK: Record<AtRiskWire["kind"], number> = { held: 0, deadline: 1, conflict: 2, out_of_order: 3, unplaced: 4, needs_estimate: 5 }

export interface RiskRow {
  key: string
  item: AtRiskWire
  /** For a held one: every earlier one it waits on. */
  ends: (OrderEnd | null)[]
  /** For a held one that is also late: its one row says that too (FR-044). */
  deadline?: Extract<AtRiskWire, { kind: "deadline" }>
}

/** Which Todo or repeat a row is about. */
const about = (item: AtRiskWire): string => (item.todoId ?? item.seriesId)!

/**
 * One row for each held Todo or repeat, naming all it waits on, and one for each two that are out of order. Of the rest one
 * a Todo, its most pressing, a deadline first; none for a Todo that is held, which is what there is to put right, though
 * its row keeps what there is to say of its deadline.
 */
export function riskRows(items: readonly AtRiskWire[]): RiskRow[] {
  const rows = new Map<string, RiskRow>()
  const held = new Set<string>()
  for (const [index, item] of [...items].sort((a, b) => RANK[a.kind] - RANK[b.kind]).entries()) {
    const id = about(item)
    if (item.kind === "held") {
      held.add(id)
      const row = rows.get(`held ${id}`) ?? { key: `held ${id}`, item, ends: [] }
      row.ends.push(item.earlier)
      rows.set(row.key, row)
    } else if (item.kind === "out_of_order") {
      // Two that may not be opened are two rows all the same.
      const key = `order ${id} ${item.earlier?.id ?? index}`
      rows.set(key, { key, item, ends: [item.earlier] })
    } else if (held.has(id)) {
      if (item.kind === "deadline") rows.get(`held ${id}`)!.deadline = item
    } else if (!rows.has(id)) {
      rows.set(id, { key: id, item, ends: [] })
    }
  }
  return [...rows.values()]
}
