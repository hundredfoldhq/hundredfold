import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

/** The title a rename should save: the draft trimmed, or null when it is empty or no change (both cancel). */
export function renamedTitle(current: string, draft: string): string | null {
  const next = draft.trim()
  return next && next !== current ? next : null
}

interface TabRenameInputProps {
  /** The title being edited, which the field starts with, selected. */
  value: string
  /** Enter or leaving the field with a new title in it. `byBlur` is true for leaving: focus is going elsewhere, and must be left to go there. */
  onCommit: (title: string, byBlur: boolean) => void
  /** Escape, or Enter or leaving the field with nothing new in it. */
  onCancel: (byBlur: boolean) => void
  /** What the field is called to assistive tech: what is being renamed. */
  label?: string
  className?: string
}

/**
 * An inline title editor for a strip's tab. Enter confirms, Escape cancels, and so
 * does an empty or unchanged title. Its keys and presses stop here: a tab's own handlers would read
 * the arrows, Delete and Backspace as moving or closing the tab, and a press would start its drag.
 */
export function TabRenameInput({ value, onCommit, onCancel, label = 'Rename tab', className = '' }: TabRenameInputProps) {
  const ref = useRef<HTMLInputElement>(null)
  // Enter and Escape end the edit, and the blur that follows must not end it a second time.
  const done = useRef(false)
  useEffect(() => { ref.current?.select() }, [])
  const finish = (draft: string | null, byBlur = false) => {
    if (done.current) return
    done.current = true
    const next = draft === null ? null : renamedTitle(value, draft)
    if (next) onCommit(next, byBlur)
    else onCancel(byBlur)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value) }
    else if (event.key === 'Escape') { event.preventDefault(); finish(null) }
  }
  return (
    <input
      ref={ref}
      autoFocus
      data-pane-focus-preserving
      data-pane-tab-rename
      aria-label={label}
      defaultValue={value}
      maxLength={200}
      onKeyDown={onKeyDown}
      onBlur={(event) => finish(event.currentTarget.value, true)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      className={`min-w-0 flex-1 rounded-[var(--radius-sm)] border border-[var(--accent)] bg-[var(--bg)] px-1 text-inherit outline-none ${className}`}
    />
  )
}

/**
 * The edit state of one renameable title: `start` (absent when there is nothing to rename with, so a
 * menu or key offering it can tell), whether it is `renaming`, and the props its `input` takes while it is.
 * `onEnd` runs when the edit ends by the keyboard, to hand focus back; an edit that ends by focus moving on leaves it where it went.
 */
export function useInlineRename(save: ((title: string) => void | Promise<void>) | undefined, onEnd?: () => void) {
  const [renaming, setRenaming] = useState(false)
  const end = (byBlur: boolean) => { setRenaming(false); if (!byBlur) onEnd?.() }
  return {
    renaming,
    start: save ? () => setRenaming(true) : undefined,
    input: renaming && save ? { onCommit: (title: string, byBlur: boolean) => { end(byBlur); void save(title) }, onCancel: end } : undefined,
  }
}

/**
 * Hands focus back to the element an edit was ended on by the keyboard, with no focus ring: the Enter that ended the
 * edit is not a move onto it, so the ring (a box round the element) stays off until the next key pressed on it, or
 * until it loses focus. The mark is an attribute, which the focus ring rules skip.
 */
export function focusAfterKeyboardEdit(element: HTMLElement | null) {
  if (!element) return
  element.focus()
  if (document.activeElement !== element) return
  element.setAttribute('data-focus-quiet', '')
  const lift = () => {
    element.removeAttribute('data-focus-quiet')
    element.removeEventListener('keydown', lift)
    element.removeEventListener('blur', lift)
  }
  element.addEventListener('keydown', lift)
  element.addEventListener('blur', lift)
}
