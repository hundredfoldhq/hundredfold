import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useTabState } from '@/components/shell/tabs/tab-state'
import { parseDocTabId, type DocTabRef } from '@/routes/chat/layout/tab-kind'
import { docKey } from './doc-key'

/*
 * Where the reader left each document tab. A pane draws only the tab in front, so a tab that comes back is built anew,
 * at its top: what scrolls in it (`data-scrollable`) is put back where it was. Held for the page's life, until the tab
 * closes. The boards keep their own place, by the card the reader was on (use-board-scroll.ts), and a sub-agent's
 * conversation follows its end as a chat does.
 */

const SCROLLER = '[data-scrollable]'
const KEEP_THEIR_OWN: ReadonlySet<DocTabRef['kind']> = new Set(['todos', 'board', 'todo-board', 'subagent'])

/** How long a tab may take to load as far down as it was left. */
const LOAD_MS = 10_000
/** How long the place is held once reached, while what is above it may still be loading. */
const SETTLE_MS = 1_500
/** What the reader does that makes the place theirs from then on. */
const READER_INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

interface Place {
  /** What the tab showed (a page tab's section, job or note): its offsets mean nothing for anything else. */
  showing: string
  /** The offset of each scroller, by its order in the tab. */
  tops: Map<number, number>
}

const places = new Map<string, Place>()

/** The tab closed: opened again, it starts at its top. */
export function forgetTabScroll(tabId: string): void {
  const doc = parseDocTabId(tabId)
  if (doc && !KEEP_THEIR_OWN.has(doc.kind)) places.delete(docKey(doc))
}

const scrollersIn = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>(SCROLLER)]

function remember(key: string, showing: string, root: HTMLElement, target: EventTarget | null): void {
  // A hidden scroller reports 0, which is not where the reader is.
  if (!(target instanceof HTMLElement) || !target.matches(SCROLLER) || target.clientHeight === 0) return
  const kept = places.get(key)
  const place = kept?.showing === showing ? kept : { showing, tops: new Map<number, number>() }
  place.tops.set(scrollersIn(root).indexOf(target), target.scrollTop)
  places.set(key, place)
}

/**
 * Puts each scroller back, before the first paint when the tab's content is at hand and otherwise on the frame it is long
 * enough. An offset is set again only when the content's height has changed since: a tab that scrolls itself somewhere
 * (to a comment it was opened for) is left there. Returns the release, which calls `onDone` too.
 */
function putBack(root: HTMLElement, tops: ReadonlyMap<number, number>, onDone: () => void): () => void {
  /** The content's height when each scroller was last put back, by its order. */
  const placedAt = new Map<number, number>()
  const allPlaced = () => placedAt.size === tops.size
  let frame = 0
  let until = performance.now() + LOAD_MS
  const place = (asFarAsItGoes: boolean) => {
    const loading = !allPlaced()
    const scrollers = scrollersIn(root)
    for (const [index, top] of tops) {
      const node = scrollers[index]
      if (!node || node.scrollHeight === placedAt.get(index)) continue
      if (!asFarAsItGoes && node.scrollHeight - node.clientHeight < top) continue
      placedAt.set(index, node.scrollHeight)
      node.scrollTop = top
    }
    if (loading && allPlaced()) until = performance.now() + SETTLE_MS
  }
  const release = () => {
    cancelAnimationFrame(frame)
    for (const type of READER_INPUTS) root.removeEventListener(type, release, true)
    onDone()
  }
  const step = () => {
    const late = performance.now() >= until
    // Shorter than it was, and no longer loading: as far down as it goes.
    place(late && !allPlaced())
    if (late) release()
    else frame = requestAnimationFrame(step)
  }
  for (const type of READER_INPUTS) root.addEventListener(type, release, { capture: true, passive: true })
  place(false)
  frame = requestAnimationFrame(step)
  return release
}

export function TabScroll({ doc, children }: { doc: DocTabRef; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const key = KEEP_THEIR_OWN.has(doc.kind) ? null : docKey(doc)
  const state = useTabState(doc.kind === 'app' ? doc.tabId : '')
  const showing = useRef('')
  showing.current = JSON.stringify(state ?? null)

  useLayoutEffect(() => {
    const node = root.current
    if (!node || key === null) return
    const place = places.get(key)
    let placing = false
    const release = place?.showing === showing.current && [...place.tops.values()].some((top) => top > 0)
      ? (placing = true, putBack(node, new Map(place.tops), () => { placing = false }))
      : undefined
    // Not while putting back: the offsets a page passes through as it loads are not the reader's.
    const onScroll = (event: Event) => { if (!placing) remember(key, showing.current, node, event.target) }
    node.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll, true)
      release?.()
    }
  }, [key])

  // No box of its own: the tab's view is laid out by the pane, as it is without this.
  return <div ref={root} className="contents">{children}</div>
}
