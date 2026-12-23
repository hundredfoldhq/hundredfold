import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { EditorAnchorProvider, HeldFormProvider, type HeldForm } from "./calendar-dialog"
import { LeaveGuard } from "./leave-guard"

/* An editor opened from something on the grid is held by the calendar and not by that thing, which goes when the days shown
 * change. One that nobody has changed goes with it. One that somebody has stays, where it was, until they close it, and nothing
 * else is opened over it: who asks for another is given the focus in it (call C98). */

type Draw = (close: () => void) => React.ReactNode

interface Opened {
  id: number
  anchor: React.RefObject<Element | null>
  form: HeldForm
  /** It keeps what is in it by its own means, so nothing is lost with the page. */
  kept: boolean
  draw: Draw
  /** Takes it away, and tells what opened it. */
  leave: () => void
}

type Show = (opened: Opened | null) => void

const HostContext = createContext<Show | null>(null)

let nextId = 1

/** How long a closing menu takes to give the focus back to its button. */
const FOCUS_BACK_MS = 50

/** The one editor that is open, in the tab or in the sidebar: there is never a second. */
let standing: Opened | null = null
export const isEditorOpen = (): boolean => standing !== null

/** Editors that are not held by a host (a phone's Add sheet) but whose words are lost with the page all the same. */
const outside = new Set<HeldForm>()
export function holdOutside(form: HeldForm): () => void {
  outside.add(form)
  return () => { outside.delete(form) }
}
const changedAnywhere = (own: Opened | null): boolean => Boolean(own && !own.kept && own.form.changed) || [...outside].some((form) => form.changed)

/** `page` where the host is the calendar page itself: leaving it, with an editor somebody has changed, is asked about (leave-guard.tsx). */
export function EditorHost({ children, page = false }: { children: React.ReactNode; page?: boolean }) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const mine = useRef<Opened | null>(null)
  const show = useCallback<Show>((next) => {
    mine.current = next
    setOpened(next)
  }, [])
  useEffect(() => () => { if (mine.current && standing === mine.current) standing = null }, [])
  const changed = useCallback(() => changedAnywhere(mine.current), [])
  return (
    <HostContext.Provider value={show}>
      {children}
      {page && <LeaveGuard changed={changed} />}
      {opened && (
        <EditorAnchorProvider key={opened.id} value={opened.anchor}>
          <HeldFormProvider value={opened.form}>{opened.draw(opened.leave)}</HeldFormProvider>
        </EditorAnchorProvider>
      )}
    </HostContext.Provider>
  )
}

export interface EditorHandle {
  isOpen: boolean
  /** Draws an editor beside the anchor, and says whether it did: not over one that somebody has changed.
   *  `held` is for one that keeps what is in it by its own means, `beside` for a list whose rows share one editor. */
  open: (draw: Draw, how?: { held?: boolean; beside?: Element; onClose?: () => void }) => boolean
  /** What it is about has gone: it goes too, unless somebody has changed it. */
  release: () => void
}

/** The editor of one thing on the calendar. */
export function useEditor(anchor: React.RefObject<Element | null>): EditorHandle {
  const show = useContext(HostContext)
  if (!show) throw new Error("useEditor is for what is drawn inside an EditorHost")
  const mine = useRef<Opened | null>(null)
  const [isOpen, setOpen] = useState(false)
  const release = useCallback(() => {
    if (mine.current && !mine.current.form.changed) mine.current.leave()
  }, [])
  useEffect(() => release, [release])
  const open = useCallback<EditorHandle["open"]>((draw, { held = false, beside, onClose } = {}) => {
    if (standing?.form.changed) {
      // Once the menu it was asked from has closed, and put the focus back where it was.
      const { form } = standing
      setTimeout(() => form.focus?.(), FOCUS_BACK_MS)
      return false
    }
    standing?.leave()
    const opened: Opened = {
      id: nextId++, anchor: beside ? { current: beside } : anchor, form: { changed: held }, kept: held, draw,
      leave: () => {
        if (standing !== opened) return
        standing = null
        mine.current = null
        show(null)
        setOpen(false)
        onClose?.()
      },
    }
    standing = mine.current = opened
    setOpen(true)
    show(opened)
    return true
  }, [show, anchor])
  return useMemo(() => ({ isOpen, open, release }), [isOpen, open, release])
}
