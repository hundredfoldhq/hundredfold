// The note's title, on the page. It is the document's own, so it is saved and shared as the text is.
import { useCallback, useSyncExternalStore, type KeyboardEvent } from "react"
import type * as Y from "yjs"

const TITLE_MAX = 500
// The font is taken over the phone's own for fields, which is there to stop a zoom and would make a title small.
const SIZE = "text-[length:var(--text-title1)] font-[var(--weight-bold)] leading-[var(--leading-tight)] text-[var(--text-primary)]"
const SAME = "col-start-1 row-start-1 m-0 w-full min-w-0 whitespace-pre-wrap break-words p-0 ![font:inherit]"

function titleIn(doc: Y.Doc): Y.Text | undefined {
  for (const block of doc.getMap<Y.Map<unknown>>("blocks").values()) {
    if (block.get("sys:flavour") === "affine:page") return block.get("prop:title") as Y.Text | undefined
  }
  return undefined
}

/** What the document calls itself, or undefined while it does not hold a page. */
export function useDocTitle(doc: Y.Doc): string | undefined {
  const subscribe = useCallback((changed: () => void) => {
    doc.on("update", changed)
    return () => doc.off("update", changed)
  }, [doc])
  return useSyncExternalStore(subscribe, () => titleIn(doc)?.toString())
}

export interface TitleProps {
  value: string
  /** Absent while the title cannot be changed. */
  onChange?(title: string): void
  onUndo?(): void
  onRedo?(): void
  /** Enter goes to the words. */
  onDone?(): void
}

/** A key that belongs to a word still being composed is the input method's. */
const composing = (event: KeyboardEvent): boolean => event.nativeEvent.isComposing || event.keyCode === 229
const isHistory = (event: KeyboardEvent): boolean => (event.ctrlKey || event.metaKey) && /^[zy]$/i.test(event.key)
/** The keys the title answers. It keeps them: the editor listens further out, and Enter hands it the focus mid-press. */
const ours = (event: KeyboardEvent): boolean => event.key === "Enter" || isHistory(event)

export function NoteTitle({ value, onChange, onUndo, onRedo, onDone }: TitleProps) {
  // The history is the note's, not the field's.
  const history = (event: KeyboardEvent) => (event.shiftKey || event.key.toLowerCase() === "y" ? onRedo : onUndo)?.()
  const keys = (event: KeyboardEvent) => {
    if (!ours(event)) return
    event.stopPropagation()
    if (composing(event)) return
    event.preventDefault()
    if (event.key === "Enter") onDone?.()
    else history(event)
  }
  return (
    // The hidden copy of the words gives the field its height, whether or not it is on the page yet.
    <h1 className={`m-0 grid ${SIZE}`}>
      <span aria-hidden className={`invisible ${SAME}`}>{value || "Untitled"} </span>
      <textarea
        aria-label="Title"
        rows={1}
        maxLength={TITLE_MAX}
        placeholder="Untitled"
        readOnly={!onChange}
        value={value}
        onChange={(event) => onChange?.(event.target.value.replace(/[\r\n]+/g, " "))}
        onKeyDown={keys}
        className={`resize-none overflow-hidden border-0 bg-transparent outline-none placeholder:text-[var(--text-tertiary)] ${SAME}`}
      />
    </h1>
  )
}
