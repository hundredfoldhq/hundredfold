/* What opens beside the list, "New entry" and an entry's details: a panel, and on a phone a view of its own with a way
 * back. Not an overlay. */
import { useLayoutEffect, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { ArrowLeft, X } from "@/components/ui/icon"
import { useKeptFocus } from "./use-kept-focus"

export interface PaneProps {
  phone: boolean
  /** What the region is called. */
  label: string
  title: string
  closeLabel: string
  onClose: () => void
  /** A phone's bar under the view. */
  foot?: ReactNode
  /** Takes the focus as it opens, where nothing inside it asks for it. */
  takesFocus?: boolean
  children: ReactNode
}

/** Opened by a press on a row or a link, so the focus goes with it; never from somewhere it is in use. */
function useOpensWithFocus(box: React.RefObject<HTMLElement | null>, wanted: boolean) {
  useLayoutEffect(() => {
    const at = document.activeElement
    if (!wanted || !box.current || (at !== document.body && !at?.matches("[data-opens]"))) return
    box.current.tabIndex = -1
    box.current.focus({ preventScroll: true })
    box.current.addEventListener("blur", (event) => (event.currentTarget as HTMLElement).removeAttribute("tabindex"), { once: true })
  }, [box, wanted])
}

export function Pane({ phone, label, title, closeLabel, onClose, foot, takesFocus = false, children }: PaneProps) {
  const kept = useKeptFocus<HTMLElement>()
  useOpensWithFocus(kept.ref, takesFocus)
  // Escape leaves, as it does anywhere. One pressed in a dialog over the panel is the dialog's.
  const escape = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return
    event.preventDefault()
    onClose()
  }
  if (phone) {
    return (
      <section {...kept} className="mem-push" aria-label={label} onKeyDown={escape}>
        <header className="mem-push__h">
          <button type="button" className="mem-back" aria-label="Back to Memory" onClick={onClose}><ArrowLeft size={20} aria-hidden /><span aria-hidden>Memory</span></button>
          <h1>{title}</h1>
        </header>
        <div className="mem-push__b">{children}</div>
        {foot}
      </section>
    )
  }
  return (
    <aside {...kept} className="mem-side" aria-label={label} onKeyDown={escape}>
      <header className="mem-side__h">
        <h2>{title}</h2>
        <Button variant="ghost" size="icon" aria-label={closeLabel} onClick={onClose}><X size={16} aria-hidden /></Button>
      </header>
      <div className="mem-side__b">{children}</div>
    </aside>
  )
}
