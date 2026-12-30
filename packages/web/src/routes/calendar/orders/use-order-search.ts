import { useEffect, useState } from "react"
import { useMemberGrants } from "@/hooks/use-principal"
import { api, type WorkItemCompactWire } from "@/lib/api"
import type { OrderEnd } from "@/lib/orders"

/* The Todos an order can name, by what is typed. The operator has the Todo search. A board member has none, and reads the
 * lists of their own boards, which are matched here. */

/** More than a list shows, so that what it leaves out does not use up the room. */
const READ = 30
/** How many pages of one board's list a member's search reads: a hundred Todos each. */
const MEMBER_PAGES = 5

const endOf = ({ id, title, status }: WorkItemCompactWire): OrderEnd => ({ type: "todo", id, title, status })

/** A cancelled one is refused as an earlier one, so it is not offered. */
const offered = (todo: WorkItemCompactWire): boolean => todo.status !== "cancelled"

async function boardMatches(department: string, needle: string): Promise<WorkItemCompactWire[]> {
  const found: WorkItemCompactWire[] = []
  let offset: number | null = 0
  for (let page = 0; page < MEMBER_PAGES && offset !== null && found.length < READ; page += 1) {
    const read: Awaited<ReturnType<typeof api.listWorkItems>> = await api.listWorkItems({ department, offset, limit: 100 })
    found.push(...read.workItems.filter((todo) => offered(todo) && `${todo.id} ${todo.title}`.toLowerCase().includes(needle)))
    offset = read.nextOffset ?? null
  }
  return found
}

async function search(text: string, boards: readonly string[] | null): Promise<OrderEnd[]> {
  const found = boards === null
    ? (await api.searchWorkItems({ text, limit: READ })).workItems.filter(offered)
    : (await Promise.all(boards.map((board) => boardMatches(board, text.toLowerCase())))).flat()
  return found.map(endOf)
}

export interface OrderSearch {
  results: OrderEnd[]
  failed: boolean
  /** What is typed has not been answered yet. */
  pending: boolean
}

interface Answer {
  text: string
  results: OrderEnd[]
  failed: boolean
}

/** Nothing until two characters are typed, and nothing that was found for something else. */
export function useOrderSearch(query: string): OrderSearch {
  const grants = useMemberGrants()
  const boards = grants === null ? null : grants.map((grant) => grant.department).join("\n")
  const [answer, setAnswer] = useState<Answer | null>(null)
  const text = query.trim()
  const asked = text.length >= 2
  useEffect(() => {
    // Forgotten here, so that the same words typed again wait for a new answer.
    setAnswer(null)
    if (!asked) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void search(text, boards === null ? null : boards.split("\n").filter(Boolean))
        .then((results) => { if (!cancelled) setAnswer({ text, results, failed: false }) })
        .catch(() => { if (!cancelled) setAnswer({ text, results: [], failed: true }) })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [text, asked, boards])
  // The answer on hand may be for what was typed a moment ago, and Enter would pick from it.
  const current = asked && answer?.text === text ? answer : null
  return { results: current?.results ?? [], failed: current?.failed ?? false, pending: asked && current === null }
}
