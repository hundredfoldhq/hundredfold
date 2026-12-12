import { useEffect, useId, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react"

/* The machinery under a comment composer's pickers (`@` employees, `~` sessions): it watches the
 * text and the caret, and while the caret sits at the end of a token it offers candidates for it.
 * The composer keeps its own submit rules — it asks `onKeyDown` first, and only an event the picker
 * did not take reaches them, which is what keeps Enter from sending while the list is open. */

export interface TokenPicker {
  open: boolean
  /** True when the picker took the key (the caller must not act on it). */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean
  /** The textarea's change handler: writes the text and follows the caret. */
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void
  /** The textarea's select handler: the caret moved without the text changing. */
  onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => void
  list: ReactNode
}

/** What each key does while the list is open: a step through it, or a verb. */
const KEY_ACTION: Record<string, 1 | -1 | "choose" | "dismiss"> = {
  ArrowDown: 1,
  ArrowUp: -1,
  Enter: "choose",
  Tab: "choose",
  Escape: "dismiss",
}

/** Put the caret where an insertion left it, once React has written the text. */
function useCaretAfterInsert(value: string, textareaRef: RefObject<HTMLTextAreaElement | null>) {
  const pending = useRef<number | null>(null)
  useEffect(() => {
    const at = pending.current
    const textarea = textareaRef.current
    if (at === null || !textarea) return
    pending.current = null
    textarea.focus()
    textarea.setSelectionRange(at, at)
  }, [value, textareaRef])
  return (at: number) => {
    pending.current = at
  }
}

export interface TokenPickerOptions<T> {
  value: string
  setValue: (value: string) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  /** The token being typed at the caret, if any: `start` is where it begins, `query` what follows its marker. */
  find: (text: string, caret: number) => { start: number; query: string } | null
  /** The candidates for a query, or none while no token is being typed (`null`). A hook: it may read queries. */
  useCandidates: (query: string | null) => T[]
  /** Replace the typed token with the chosen candidate. */
  insert: (text: string, start: number, caret: number, candidate: T) => { value: string; caret: number }
  /** The list, given the candidates and what to do with a click. */
  renderList: (props: { id: string; candidates: T[]; selected: number; onChoose: (candidate: T) => void }) => ReactNode
}

export function useTokenPicker<T>({ value, setValue, textareaRef, find, useCandidates, insert, renderList }: TokenPickerOptions<T>): TokenPicker {
  const listId = useId()
  const [caret, setCaret] = useState(0)
  const [selected, setSelected] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const placeCaret = useCaretAfterInsert(value, textareaRef)
  const active = find(value, caret)
  const typing = active !== null
  // Escape dismisses that one token until the caret leaves it.
  useEffect(() => {
    if (!typing) setDismissedAt(null)
  }, [typing])
  const shown = active && active.start !== dismissedAt ? active : null
  const found = useCandidates(shown ? shown.query : null)
  const candidates = shown ? found : []
  const open = candidates.length > 0
  const index = Math.min(selected, Math.max(candidates.length - 1, 0))

  const choose = (candidate: T) => {
    if (!active) return
    const next = insert(value, active.start, caret, candidate)
    placeCaret(next.caret)
    setValue(next.value)
    setCaret(next.caret)
  }

  return {
    open,
    onChange: (event) => {
      setValue(event.target.value)
      setCaret(event.target.selectionStart)
      setSelected(0)
    },
    onSelect: (event) => setCaret(event.currentTarget.selectionStart),
    onKeyDown: (event) => {
      const action = open ? KEY_ACTION[event.key] : undefined
      if (!action) return false
      if (action === "choose") choose(candidates[index])
      else if (action === "dismiss") {
        event.stopPropagation()
        setDismissedAt(active?.start ?? null)
      } else setSelected((index + action + candidates.length) % candidates.length)
      event.preventDefault()
      return true
    },
    list: open && renderList({ id: listId, candidates, selected: index, onChoose: choose }),
  }
}
