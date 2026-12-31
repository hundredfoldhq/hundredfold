import { useEffect, useState } from "react"
import { api, type WorkItemCompactWire } from "@/lib/api"

/* The Todos the parent picker offers: recent ones until two characters are typed, then a text search. The operator has a list
 * of every Todo and a search over them. A board member has neither, so each board the caller names is listed on its own, by the
 * same text (whole words, or a Todo's ID), and the answers are merged here. */

const SHOWN = 8

export const isClosed = (status: string): boolean => status === "done" || status === "cancelled"

export type ParentSearch = { results: WorkItemCompactWire[]; failed: boolean }

/** The best of each board in turn, so one board does not crowd out the rest, with the Todo whose ID was typed ahead of all. */
function merged(lists: WorkItemCompactWire[][], text: string): WorkItemCompactWire[] {
  const rows: WorkItemCompactWire[] = []
  for (let rank = 0; lists.some((list) => rank < list.length); rank += 1) {
    for (const list of lists) if (rank < list.length) rows.push(list[rank]!)
  }
  return rows.sort((a, b) => Number(b.id === text) - Number(a.id === text)).slice(0, SHOWN)
}

async function everyTodo(text: string): Promise<WorkItemCompactWire[]> {
  const page = text ? api.searchWorkItems({ text, limit: SHOWN }) : api.listWorkItems({ limit: SHOWN })
  return (await page).workItems
}

async function boardTodos(board: string, text: string): Promise<WorkItemCompactWire[]> {
  const { workItems } = await api.listWorkItems({ department: board, limit: SHOWN, ...(text ? { q: text } : {}) })
  // A sub-Todo can name a department other than the board it is on, which a member may not be told. A repeat under it goes on this board.
  return workItems.map((todo) => ({ ...todo, department: board }))
}

/** `boards` are the ones to read, for someone with no search over every Todo; left out, every Todo is searched.
 *  A failed read is reported, not taken as "no matches". */
export function useParentSearch(itemId: string, query: string, boards?: readonly string[]): ParentSearch {
  const [state, setState] = useState<ParentSearch>({ results: [], failed: false })
  // One string, so the same boards in a new array are not read again.
  const named = boards?.join("\n")
  useEffect(() => {
    const text = query.trim()
    const searching = text.length >= 2
    const asked = searching ? text : ""
    // A closed Todo cannot take a sub-task: the recent list leaves it out, a search shows it as unavailable.
    const offered = (todo: WorkItemCompactWire) => todo.id !== itemId && (searching || !isClosed(todo.status))
    let cancelled = false
    const timer = window.setTimeout(() => {
      const reads = named === undefined ? [everyTodo(asked)] : named.split("\n").filter(Boolean).map((board) => boardTodos(board, asked))
      void Promise.all(reads)
        .then((lists) => { if (!cancelled) setState({ results: merged(lists.map((list) => list.filter(offered)), asked), failed: false }) })
        .catch(() => { if (!cancelled) setState({ results: [], failed: true }) })
    }, text ? 200 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [itemId, query, named])
  return state
}
