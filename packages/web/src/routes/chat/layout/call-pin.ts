import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { useLiveCallSessionId } from '@/lib/voice/live-call'
import { isPinned, pinTab, unpinTab } from './pinned-tabs'
import { groupOfSession, type SplitLayout } from './split-layout'

/**
 * The tab of the chat a voice call is on stays pinned for as long as the call runs. `SplitLayout.callPin` says which
 * tab that was done for and whether the call did the pinning, so a pin the person already had, or one they change
 * during the call, is theirs and outlives it. It is stored with the layout: a reload ends the call, and the pin the
 * call added comes off with it.
 */

/** The layout for a call on `chatId` (null when none is running). Returns `layout` itself when nothing changes. */
export function followCallPin(layout: SplitLayout, chatId: string | null): SplitLayout {
  const held = layout.callPin
  if (held && held.tabId === chatId) return layout
  let next = layout
  if (held) {
    const { callPin: _over, ...rest } = layout
    next = held.added ? unpinTab(rest, held.tabId) : rest
  }
  // A new chat has no tab of its own until it is created, so this runs again once it does.
  if (!chatId || !groupOfSession(next, chatId)) return next
  const added = !isPinned(next, chatId)
  return { ...(added ? pinTab(next, chatId) : next), callPin: { tabId: chatId, added } }
}

/** The person unpinning the call's tab: the call leaves its pin alone from then on, this one and any they add. */
export function claimCallPin(layout: SplitLayout, tabId: string): SplitLayout {
  return layout.callPin?.tabId === tabId && layout.callPin.added ? { ...layout, callPin: { tabId, added: false } } : layout
}

/** A tab item with the voice mark, when it is the call's chat. */
export function markCallTab<T extends { id: string }>(item: T, chatId: string | null): T & { voice?: boolean } {
  return item.id === chatId ? { ...item, voice: true } : item
}

/** Keeps the stored layout's call pin in step with the running call, once the layout has loaded. */
export function useCallPin(layout: SplitLayout, hydrated: boolean, setLayout: Dispatch<SetStateAction<SplitLayout>>): void {
  const chatId = useLiveCallSessionId()
  useEffect(() => {
    // Asked only when there is something to change: with no call, the layout's owner never hears from here.
    if (hydrated && followCallPin(layout, chatId) !== layout) setLayout((current) => followCallPin(current, chatId))
  }, [chatId, hydrated, layout, setLayout])
}
