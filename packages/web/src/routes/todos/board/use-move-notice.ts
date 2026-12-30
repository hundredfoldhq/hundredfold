import { useCallback, useEffect, useRef } from "react"
import { dismissNotice, raiseNotice } from "@/lib/notices"

/** Names a Todo's last move on the notice stack, so a later move of the same Todo can take it back. */
const moveKey = (todoId: string) => `todo-move:${todoId}`

/**
 * What a move on the board did, with its Undo when there is one. `retractUndo` takes it back once the Todo has moved
 * again, and leaving the board takes back every Undo it offered: the move they run is this board's.
 */
export function useMoveNotice() {
  const timers = useRef(new Set<number>())
  const offered = useRef(new Set<string>())

  const sayMoved = useCallback((todoId: string, title: string, undo?: () => void) => {
    // A tick later: saying it inside the mutation's callback took the card off the board for a frame.
    const timer = window.setTimeout(() => {
      timers.current.delete(timer)
      const key = moveKey(todoId)
      if (undo) offered.current.add(key)
      raiseNotice({ key, level: "success", title, ...(undo ? { action: { label: "Undo", run: undo } } : {}) })
    }, 0)
    timers.current.add(timer)
  }, [])
  const retractUndo = useCallback((todoId: string) => dismissNotice(moveKey(todoId)), [])

  useEffect(() => {
    const pending = timers.current
    const keys = offered.current
    return () => {
      for (const timer of pending) window.clearTimeout(timer)
      pending.clear()
      for (const key of keys) dismissNotice(key)
      keys.clear()
    }
  }, [])
  return { sayMoved, retractUndo }
}
