import { useCallback, useContext, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { gatewayTransport } from '@/lib/gateway-transport'
import { PaneTabIdContext } from '@/components/chat/pane-tabs-context'

const acknowledgments = new Map<string, Set<(sentValue: string) => void>>()

function readDraft(key: string): string | null {
  try { return sessionStorage.getItem(key) ?? '' } catch { return null }
}
function writeDraft(key: string, value: string): void {
  try {
    if (value) sessionStorage.setItem(key, value)
    else sessionStorage.removeItem(key)
  } catch { /* A disabled/full store must not prevent composing or sending. */ }
}

/** Composers listening for text handed back to their chat's draft. */
const restoreListeners = new Map<string, Set<(text: string) => void>>()

/** Puts text back into a chat's draft ahead of whatever is already there, and says so to the composer showing it: the
 *  way an edit that lost its message (it was sent while the edit was open) is not lost with it. */
export function restoreDraft(sessionId: string, text: string): void {
  const key = draftScope() + sessionId
  const listeners = restoreListeners.get(key)
  if (listeners?.size) {
    listeners.forEach((listen) => listen(text))
    return
  }
  const existing = readDraft(key) ?? ''
  writeDraft(key, existing.trim() ? `${text}\n\n${existing}` : text)
}

type DraftOwner = { key: string; value: string }

function useDraftAcknowledgment(owner: RefObject<DraftOwner>, updateValue: Dispatch<SetStateAction<string>>) {
  const { key } = owner.current
  const storedAtRender = readDraft(key)
  useEffect(() => {
    const listeners = acknowledgments.get(key) ?? new Set<(sentValue: string) => void>()
    const clearAcknowledged = (sentValue: string) => {
      if (owner.current.key !== key || owner.current.value !== sentValue) return
      owner.current.value = ''
      updateValue('')
    }
    listeners.add(clearAcknowledged)
    acknowledgments.set(key, listeners)
    // Reconcile an acknowledgment that arrived between render and subscription.
    const stored = readDraft(key)
    if (storedAtRender !== null && stored !== null && stored !== storedAtRender) {
      owner.current.value = stored
      updateValue(stored)
    }
    return () => {
      listeners.delete(clearAcknowledged)
      if (!listeners.size) acknowledgments.delete(key)
    }
  }, [key, storedAtRender, owner, updateValue])
}

function draftScope(): string {
  return `hundredfold-chat-draft:${gatewayTransport().profile.origin}:`
}

/** Drops the draft of a new chat tab that left the layout (closed, evicted): its id may be minted again. */
export function forgetNewChatDraft(tabId: string): void {
  writeDraft(draftScope() + tabId, '')
}

/** Text handed back by `restoreDraft` goes ahead of the current draft, and the composer says where it came from. */
function useRestoredDraft(key: string, setValue: Dispatch<SetStateAction<string>>) {
  const [restored, setRestored] = useState(false)
  useEffect(() => {
    const listeners = restoreListeners.get(key) ?? new Set<(text: string) => void>()
    const listen = (text: string) => {
      setValue((current) => (current.trim() ? `${text}\n\n${current}` : text))
      setRestored(true)
    }
    listeners.add(listen)
    restoreListeners.set(key, listeners)
    return () => {
      listeners.delete(listen)
      if (!listeners.size) restoreListeners.delete(key)
      setRestored(false)
    }
  }, [key, setValue])
  const clearRestored = useCallback(() => setRestored(false), [])
  return { restored, clearRestored }
}

/** Text survives pane/route remounts and reload in this tab, scoped to its gateway. A composer with
 *  no session yet keeps one shared draft, except a new chat tab of the layout, which keeps its own
 *  under its tab id: several can be open at once. */
export function useChatDraft(sessionId: string | null) {
  const scope = draftScope()
  const blank = useContext(PaneTabIdContext) ?? 'new'
  const key = scope + (sessionId ?? blank)
  const [value, updateValue] = useState(() => readDraft(key) ?? '')
  const owner = useRef({ key, value })
  if (owner.current.key !== key) {
    const previous = owner.current
    if (previous.key === scope + blank && sessionId) {
      // First-send adoption keeps the composer mounted while assigning its id.
      writeDraft(previous.key, '')
      previous.key = key
      writeDraft(key, previous.value)
    } else {
      owner.current = { key, value: readDraft(key) ?? '' }
      updateValue(owner.current.value)
    }
  }
  useDraftAcknowledgment(owner, updateValue)
  const setValue: Dispatch<SetStateAction<string>> = useCallback((next) => {
    const current = owner.current
    current.value = typeof next === 'function' ? next(current.value) : next
    writeDraft(current.key, current.value)
    updateValue(current.value)
  }, [])
  const { restored, clearRestored } = useRestoredDraft(key, setValue)
  function pendingSend() {
    const current = owner.current
    const sentValue = current.value
    const storedAtSend = readDraft(current.key)
    return () => {
      // A late acknowledgment may belong to an unmounted or newly adopted pane.
      // Preserve any edits made while the request was in flight.
      const stored = readDraft(current.key)
      if (current.value !== sentValue || (stored !== null && stored !== storedAtSend)) return
      current.value = ''
      writeDraft(current.key, '')
      acknowledgments.get(current.key)?.forEach(notify => notify(sentValue))
      if (owner.current === current) updateValue('')
    }
  }
  return { value, setValue, pendingSend, restored, clearRestored }
}
