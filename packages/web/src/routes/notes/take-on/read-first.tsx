// What keeps a press that lets agents use the operator's notes to words that were there to be read, on the list and on a
// Todo: words that changed leave the button off until they are said to be read, and nothing is counted just after the
// words on the page change.
import { useLayoutEffect, useRef, useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"

/** How long after the words on the page change before a press counts: it may have been meant for what was there. */
export const SETTLE_MS = 800

/** Whether these words have been on the page long enough for a press to be about them. */
export function useSettled(words: string): () => boolean {
  const since = useRef(0)
  useLayoutEffect(() => { since.current = Date.now() }, [words])
  return () => Date.now() - since.current >= SETTLE_MS
}

export const CHANGED = "This changed while you were reading. Here it is as it is now."

/** Whether these words are new since first drawn, and since they were last said to be read. */
export function useRead(words: string) {
  const [first] = useState(words)
  const [read, setRead] = useState(first)
  return { words, unread: words !== read, changed: words !== read || words !== first, setRead }
}

export function ReadBox({ read, settled, className }: { read: ReturnType<typeof useRead>; settled: () => boolean; className?: string }) {
  return (
    <label className={`flex min-h-11 items-center gap-2 text-[length:var(--text-footnote)] ${className ?? ""}`}>
      <Checkbox checked={!read.unread} onChange={(event) => { if (settled()) read.setRead(event.target.checked ? read.words : "") }} />
      I’ve read the new version
    </label>
  )
}
