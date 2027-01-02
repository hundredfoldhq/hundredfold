import { useCallback, useRef, useState } from 'react'
import type { Message } from '@/lib/conversations'

type PickSession = (sessionId: string) => void
type CreatedSession = (sessionId: string, pending?: Message) => void

export function useGridPickerPane() {
  const sequence = useRef(0)
  const [paneKey, setPaneKey] = useState<string | null>(null)
  const open = useCallback(() => {
    setPaneKey((current) => current ?? `__picker__:${++sequence.current}`)
  }, [])
  const close = useCallback(() => setPaneKey(null), [])
  const bind = useCallback((onPick: PickSession, onAdd: PickSession, onSessionCreated: CreatedSession) => (
    paneKey ? {
      paneKey,
      onPick: (sessionId: string) => {
        close()
        onPick(sessionId)
      },
      onSessionCreated: (sessionId: string, pending?: Message) => {
        onAdd(sessionId)
        close()
        onSessionCreated(sessionId, pending)
      },
      onClose: close,
    } : undefined
  ), [close, paneKey])
  return { paneKey, open, close, bind }
}

/** What Open beside does, or undefined where it would show nothing: a phone draws one pane, so a page or a document in
 *  front takes the picker's place, and an open picker is already what is there. */
export function openBesideAction(picker: { paneKey: string | null; open: () => void }, mobile: boolean, frontIsDoc: boolean): (() => void) | undefined {
  return mobile && (frontIsDoc || picker.paneKey) ? undefined : picker.open
}
