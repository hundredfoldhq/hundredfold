import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { EditorAnchorProvider, HeldFormProvider } from "./calendar-dialog"

/* An editor opened from something on the grid is held by the calendar and not by that thing, which goes when the days shown
 * change. One that nobody has changed goes with it. One that somebody has stays, where it was, until they close it (call C98). */

type Draw = (close: () => void) => React.ReactNode

interface Opened {
  id: number
  anchor: React.RefObject<Element | null>
  /** Whether what is in it would be lost. */
  held: React.RefObject<boolean>
  draw: Draw
  onClose: () => void
}

interface Host {
  open: (editor: Opened) => void
  remove: (id: number) => void
}

const HostContext = createContext<Host | null>(null)

let nextId = 1

export function EditorHost({ children }: { children: React.ReactNode }) {
  const [opened, setOpened] = useState<Opened[]>([])
  const host = useMemo<Host>(() => ({
    open: (editor) => setOpened((all) => [...all, editor]),
    remove: (id) => setOpened((all) => all.filter((one) => one.id !== id)),
  }), [])
  return (
    <HostContext.Provider value={host}>
      {children}
      {opened.map(({ id, anchor, held, draw, onClose }) => (
        <EditorAnchorProvider key={id} value={anchor}>
          <HeldFormProvider value={held}>{draw(() => { host.remove(id); onClose() })}</HeldFormProvider>
        </EditorAnchorProvider>
      ))}
    </HostContext.Provider>
  )
}

export interface EditorHandle {
  isOpen: boolean
  /** Draws an editor beside the anchor. `held` is for one that keeps what is in it by its own means. */
  open: (draw: Draw, how?: { held?: boolean; onClose?: () => void }) => void
  /** What it is about has gone: it goes too, unless somebody has changed it. */
  release: () => void
}

/** The editor of one thing on the calendar. */
export function useEditor(anchor: React.RefObject<Element | null>): EditorHandle {
  const host = useContext(HostContext)
  if (!host) throw new Error("useEditor is for what is drawn inside an EditorHost")
  const mine = useRef<{ id: number; held: React.RefObject<boolean> } | null>(null)
  const [isOpen, setOpen] = useState(false)
  const release = useCallback(() => {
    if (!mine.current || mine.current.held.current) return
    host.remove(mine.current.id)
    mine.current = null
    setOpen(false)
  }, [host])
  useEffect(() => release, [release])
  const open = useCallback<EditorHandle["open"]>((draw, { held: holds = false, onClose } = {}) => {
    const held = { current: holds }
    const id = nextId++
    mine.current = { id, held }
    setOpen(true)
    host.open({ id, anchor, held, draw, onClose: () => { mine.current = null; setOpen(false); onClose?.() } })
  }, [host, anchor])
  return { isOpen, open, release }
}
