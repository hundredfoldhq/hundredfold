import { useMemo } from 'react'
import { readAnchorFromDom, type ReadAnchor } from '@/components/chat/transcript-virtualizer'
import { distanceFromBottom, STICK_THRESHOLD_PX } from '@/hooks/stick-geometry'

/**
 * Where the reader left each chat, so reopening one puts them back there.
 *
 * Only a reader who was reading has a place. One at the bottom keeps none, so
 * the chat reopens on its newest message and not on what was newest when they
 * left it.
 */

export interface ReadPosition {
  scrollTop: number
  /** The same place as a row: a windowed transcript's offsets move as it measures. */
  anchor: ReadAnchor | null
}

/** An attribute value safe inside a `[name="…"]` selector. */
function escapeAttributeValue(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')
}

export interface ReadPositions {
  /** What the chat's transcript shows now: null at the bottom, undefined when it
   *  is not on screen and so has nothing to say (a phone back at the list). */
  capture: (sessionId: string) => ReadPosition | null | undefined
  keep: (sessionId: string, position: ReadPosition | null | undefined) => void
  save: (sessionId: string) => void
  scrollTopFor: (sessionId: string) => number | undefined
  anchorFor: (sessionId: string) => ReadAnchor | undefined
}

export function createReadPositions(root: ParentNode = document): ReadPositions {
  const kept = new Map<string, ReadPosition>()
  const capture: ReadPositions['capture'] = (sessionId) => {
    const scroller = root.querySelector<HTMLElement>(`[data-chat-pane-session="${escapeAttributeValue(sessionId)}"] .chat-messages-scroll`)
    if (!scroller?.clientHeight) return undefined
    if (distanceFromBottom(scroller) <= STICK_THRESHOLD_PX) return null
    return { scrollTop: scroller.scrollTop, anchor: readAnchorFromDom(scroller) }
  }
  const keep: ReadPositions['keep'] = (sessionId, position) => {
    if (position) kept.set(sessionId, position)
    else if (position === null) kept.delete(sessionId)
  }
  return {
    capture,
    keep,
    save: (sessionId) => keep(sessionId, capture(sessionId)),
    scrollTopFor: (sessionId) => kept.get(sessionId)?.scrollTop,
    anchorFor: (sessionId) => kept.get(sessionId)?.anchor ?? undefined,
  }
}

export function useReadPositions(): ReadPositions {
  return useMemo(() => createReadPositions(), [])
}
