import { useCallback, useRef, useState } from "react"
import type { CommitLabel } from "./pickers/labels-picker-content"

/** The labels of a Todo that is not made yet. A label can still be on its way to being created when the Todo is submitted, so
 *  the ids to send are asked for with `settled`, and one that arrives after the draft was cleared is not put on the next. */
export function useDraftLabels() {
  const [draft, setDraft] = useState<{ number: number; ids: string[] }>({ number: 0, ids: [] })
  // What was last written, drawn or not: a submit that waited reads the label that ended the wait.
  const latest = useRef(draft)
  const creations = useRef(new Set<Promise<unknown>>())
  const write = useCallback((next: typeof draft) => {
    latest.current = next
    setDraft(next)
  }, [])

  const { number } = draft
  const commit = useCallback<CommitLabel>((label, on) => {
    if (latest.current.number !== number) return
    const others = latest.current.ids.filter((id) => id !== label.id)
    write({ number, ids: on ? [...others, label.id] : others })
  }, [number, write])

  const track = useCallback((creation: Promise<unknown>) => {
    const done = () => { creations.current.delete(creation) }
    creations.current.add(creation)
    creation.then(done, done)
  }, [])

  /** The ids once no creation is in flight, or null when one of them failed. */
  const settled = useCallback(async (): Promise<string[] | null> => {
    let failed = false
    while (creations.current.size > 0) {
      const results = await Promise.allSettled(creations.current)
      failed ||= results.some((result) => result.status === "rejected")
    }
    return failed ? null : latest.current.ids
  }, [])

  const clear = useCallback(() => write({ number: latest.current.number + 1, ids: [] }), [write])
  return { ids: draft.ids, commit, track, settled, clear }
}
