import { useEffect, useState } from "react"
import { useMemberGrants } from "@/hooks/use-principal"
import { api, type WorkItemCompactWire } from "@/lib/api"
import type { OrderEnd } from "@/lib/orders"

/* The Todos an order can name, by what is typed. The operator has the Todo search. A board member has none, and reads the
 * lists of their own boards, which are matched here. */

const SHOWN = 8
/** How many pages of one board's list a member's search reads: a hundred Todos each. */
const MEMBER_PAGES = 5

const endOf = ({ id, title, status }: WorkItemCompactWire): OrderEnd => ({ type: "todo", id, title, status })

/** A cancelled one is refused as an earlier one, so it is not offered. */
const offered = (todo: WorkItemCompactWire): boolean => todo.status !== "cancelled"

async function boardMatches(department: string, needle: string): Promise<WorkItemCompactWire[]> {
  const found: WorkItemCompactWire[] = []
  let offset: number | null = 0
  for (let page = 0; page < MEMBER_PAGES && offset !== null && found.length < SHOWN; page += 1) {
    const read: Awaited<ReturnType<typeof api.listWorkItems>> = await api.listWorkItems({ department, offset, limit: 100 })
    found.push(...read.workItems.filter((todo) => offered(todo) && `${todo.id} ${todo.title}`.toLowerCase().includes(needle)))
    offset = read.nextOffset ?? null
  }
  return found
}

async function search(text: string, boards: readonly string[] | null): Promise<OrderEnd[]> {
  const found = boards === null
    ? (await api.searchWorkItems({ text, limit: SHOWN })).workItems.filter(offered)
    : (await Promise.all(boards.map((board) => boardMatches(board, text.toLowerCase())))).flat()
  return found.slice(0, SHOWN).map(endOf)
}

export interface OrderSearch {
  results: OrderEnd[]
  failed: boolean
}

const NOTHING: OrderSearch = { results: [], failed: false }

/** Nothing until two characters are typed. */
export function useOrderSearch(query: string): OrderSearch {
  const grants = useMemberGrants()
  const boards = grants === null ? null : grants.map((grant) => grant.department).join("\n")
  const [state, setState] = useState<OrderSearch>(NOTHING)
  useEffect(() => {
    const text = query.trim()
    if (text.length < 2) {
      setState(NOTHING)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void search(text, boards === null ? null : boards.split("\n").filter(Boolean))
        .then((results) => { if (!cancelled) setState({ results, failed: false }) })
        .catch(() => { if (!cancelled) setState({ results: [], failed: true }) })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, boards])
  return state
}
