import { useCallback, useSyncExternalStore } from 'react'
import { onGatewayLayoutSwitch } from '@/lib/native-gateway-layout'

/**
 * Whether each session's context inspector is open (plan D18): a chat's, or a console's. The inspector
 * belongs to the session, not to the tab or pane it is shown in, so its state is kept per session id here,
 * in its own key, and every pane showing that session agrees. A session with no entry shows it open. The map
 * keeps the most recently changed sessions only, so the key cannot grow without end.
 *
 * Beside the open state, a request to show one section (the chat menu's Teammates entry, say) is held
 * in memory for the inspector to take: it opens the inspector, expands that section and scrolls it in.
 * The inspector has two tabs, Context and Sessions; which one a session shows is held in memory beside them.
 */

export const INSPECTOR_STORAGE_KEY = 'hundredfold-chat-inspector'
export const INSPECTOR_STORE_MAX = 200

export type InspectorSection = 'console' | 'todos' | 'model' | 'sessions' | 'context' | 'teammates' | 'attachments' | 'tools' | 'spend' | 'scheduled'

/** The inspector's tabs: the session's context, or the tree of sessions it sits in. */
export type InspectorTab = 'context' | 'sessions'

/** Stands in for a session id while the inspector belongs to a chat that is not started yet: its model controls live there too. */
export const NEW_CHAT_INSPECTOR_KEY = 'new-chat'

type OpenMap = Record<string, boolean>

const listeners = new Set<() => void>()
let cache: OpenMap | null = null
const reveals = new Map<string, { section: InspectorSection; seq: number }>()
const tabs = new Map<string, InspectorTab>()
let revealSeq = 0

function read(): OpenMap {
  if (cache) return cache
  try {
    const raw = localStorage.getItem(INSPECTOR_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    cache = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, open]) => typeof open === 'boolean')) as OpenMap
      : {}
  } catch {
    cache = {}
  }
  return cache
}

function emit(): void {
  for (const listener of listeners) listener()
}

// Another gateway's layout is now live: what was read from the last one is not this one's.
onGatewayLayoutSwitch(() => {
  cache = null
  reveals.clear()
  tabs.clear()
  emit()
})

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key !== INSPECTOR_STORAGE_KEY && event.key !== null) return
    cache = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

/** Whether `sessionId`'s inspector is open: what was last set for it, else open. */
export function isInspectorOpen(sessionId: string): boolean {
  return read()[sessionId] ?? true
}

export function setInspectorOpen(sessionId: string, open: boolean): void {
  const { [sessionId]: _previous, ...rest } = read()
  // Re-inserted last, so the oldest entries are the ones dropped.
  const entries = Object.entries({ ...rest, [sessionId]: open })
  cache = Object.fromEntries(entries.slice(Math.max(0, entries.length - INSPECTOR_STORE_MAX)))
  try {
    localStorage.setItem(INSPECTOR_STORAGE_KEY, JSON.stringify(cache))
  } catch {
    // Storage full or blocked: the state still holds for this page.
  }
  emit()
}

/** The tab `sessionId`'s inspector shows: what was last chosen for it, else Context. */
export function inspectorTabOf(sessionId: string): InspectorTab {
  return tabs.get(sessionId) ?? 'context'
}

/** Held without emitting; the oldest entries go first, so the map cannot grow without end either. */
function holdTab(sessionId: string, tab: InspectorTab): void {
  tabs.delete(sessionId)
  tabs.set(sessionId, tab)
  if (tabs.size > INSPECTOR_STORE_MAX) tabs.delete(tabs.keys().next().value as string)
}

export function setInspectorTab(sessionId: string, tab: InspectorTab): void {
  if (tabs.get(sessionId) === tab) return
  holdTab(sessionId, tab)
  emit()
}

/** Open `sessionId`'s inspector at `section`, on the tab that section lives in. */
export function revealInspectorSection(sessionId: string, section: InspectorSection): void {
  holdTab(sessionId, section === 'sessions' ? 'sessions' : 'context')
  reveals.set(sessionId, { section, seq: ++revealSeq })
  setInspectorOpen(sessionId, true)
}

/** The folded strip's buttons: open the inspector at `tab`, or fold it when it already shows that tab. */
export function toggleInspectorTab(sessionId: string, tab: InspectorTab): void {
  if (isInspectorOpen(sessionId) && inspectorTabOf(sessionId) === tab) {
    setInspectorOpen(sessionId, false)
    return
  }
  holdTab(sessionId, tab)
  setInspectorOpen(sessionId, true)
}

/** The section a reveal asked for, once: the inspector calls `taken` when it has shown it. */
export function pendingInspectorReveal(sessionId: string): { section: InspectorSection; seq: number } | null {
  return reveals.get(sessionId) ?? null
}

export function takeInspectorReveal(sessionId: string, seq: number): void {
  if (reveals.get(sessionId)?.seq === seq) reveals.delete(sessionId)
}

export function useInspectorOpen(sessionId: string | null): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(subscribe, () => (sessionId ? isInspectorOpen(sessionId) : false), () => false)
  const set = useCallback((next: boolean) => { if (sessionId) setInspectorOpen(sessionId, next) }, [sessionId])
  return [open, set]
}

export function useInspectorTab(sessionId: string | null): InspectorTab {
  return useSyncExternalStore(subscribe, () => (sessionId ? inspectorTabOf(sessionId) : 'context'), () => 'context')
}

/** The latest reveal for `sessionId`, re-read whenever the store changes. */
export function useInspectorReveal(sessionId: string | null): { section: InspectorSection; seq: number } | null {
  const seq = useSyncExternalStore(subscribe, () => (sessionId ? pendingInspectorReveal(sessionId)?.seq ?? 0 : 0), () => 0)
  return sessionId && seq ? pendingInspectorReveal(sessionId) : null
}

/** For tests: forget what was read, so the next read comes from storage. */
export function resetInspectorStoreForTest(): void {
  cache = null
  reveals.clear()
  tabs.clear()
}
