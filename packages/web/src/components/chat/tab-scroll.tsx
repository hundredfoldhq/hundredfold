import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useTabState } from '@/components/shell/tabs/tab-state'
import { parseDocTabId, type DocTabRef } from '@/routes/chat/layout/tab-kind'
import { forgetSection } from '@/routes/todos/task-page/kept-section'
import { docKey } from './doc-key'

/*
 * Where the reader left each document tab. A pane draws only the tab in front, so a tab that comes back is built anew,
 * at its top: what scrolls in it (`data-scrollable`) is put back where it was. Held for the page's life, until the tab
 * closes. The boards keep their own place, by the card the reader was on (use-board-scroll.ts), and a sub-agent's
 * conversation follows its end as a chat does.
 */

const SCROLLER = '[data-scrollable]'
const KEEP_THEIR_OWN: ReadonlySet<DocTabRef['kind']> = new Set(['todos', 'board', 'todo-board', 'subagent'])

/** Set by a view that was opened to show something of its own choosing (the calendar at a block): it is not put back. */
const OWN_PLACE = '[data-own-place]'

/** How long a tab may take to draw what scrolls in it. */
const LOAD_MS = 10_000
/** How long a scroller is put back again as its content grows, from when it is first there. Past that the page stands still. */
const SETTLE_MS = 1_500
/** What makes the place somebody else's from then on: the reader's input, or a field of the tab taking the focus. */
const TAKES_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin'] as const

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
  if (doc?.kind === 'todo') forgetSection(doc.todoId)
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

interface PuttingBack {
  /** A scroll in the tab: one this did not make ends it. True while it goes on, when the offsets are not the reader's. */
  heard: (event: Event) => boolean
  end: () => void
}

interface Placed {
  /** The content's height when it was last put back. */
  height: number
  /** The offset that gave, less than what was asked while the content is short. */
  top: number
  until: number
}

/** A scroll the browser made because the content got shorter. */
const isClamp = (node: HTMLElement, placed: Placed) => node.scrollTop < placed.top && node.scrollTop >= node.scrollHeight - node.clientHeight - 1

/** Puts a drawn scroller back if its content's height is new, for a moment after it is first there. False once that is over. */
function place(placed: Map<HTMLElement, Placed>, node: HTMLElement, top: number, now: number): boolean {
  const at = placed.get(node) ?? { height: -1, top: 0, until: now + SETTLE_MS }
  placed.set(node, at)
  if (now >= at.until) return false
  if (node.scrollHeight !== at.height) {
    at.height = node.scrollHeight
    node.scrollTop = top
    at.top = node.scrollTop
  }
  return true
}

/**
 * Puts each scroller back as soon as it is drawn, before it is painted, as far down as it goes, and again as its content
 * grows for a moment after. It never moves a page that has been standing still, and it is over as soon as anything else
 * moves it: the reader, the tab itself (to a comment, a block, the composer it focuses).
 */
function putBack(root: HTMLElement, tops: ReadonlyMap<number, number>): PuttingBack {
  const placed = new Map<HTMLElement, Placed>()
  const giveUpAt = performance.now() + LOAD_MS
  let going = true
  let frame = 0
  const end = () => {
    going = false
    cancelAnimationFrame(frame)
    drawn.disconnect()
    for (const type of TAKES_OVER) root.removeEventListener(type, end, true)
  }
  const placeAll = () => {
    if (!going) return
    if (root.querySelector(OWN_PLACE) || root.contains(document.activeElement)) return end()
    const now = performance.now()
    const scrollers = scrollersIn(root)
    const moving = [...tops].map(([index, top]) => (scrollers[index]?.clientHeight ? place(placed, scrollers[index], top, now) : now < giveUpAt))
    if (!moving.includes(true)) end()
  }
  const step = () => {
    placeAll()
    if (going) frame = requestAnimationFrame(step)
  }
  // With the commit that draws it, ahead of the scroll events of that frame; the frames are for what grows by itself.
  const drawn = new MutationObserver(placeAll)
  drawn.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-scrollable', 'data-own-place'] })
  for (const type of TAKES_OVER) root.addEventListener(type, end, { capture: true, passive: true })
  step()
  return {
    end,
    heard: ({ target }) => {
      if (!going || !(target instanceof HTMLElement) || !target.matches(SCROLLER)) return going
      const at = placed.get(target)
      // Clamped, it is put back on the next frame, whatever height the content has by then.
      if (at && isClamp(target, at)) at.height = -1
      else if (!at || Math.abs(target.scrollTop - at.top) > 1) end()
      return going
    },
  }
}

export function TabScroll({ doc, children }: { doc: DocTabRef; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const key = KEEP_THEIR_OWN.has(doc.kind) ? null : docKey(doc)
  const state = useTabState(doc.kind === 'app' ? doc.tabId : '')
  const showing = JSON.stringify(state ?? null)

  // Built again with what the tab shows, but only a tab that has just been drawn is put back.
  const drawn = useRef<string | null>(null)
  useLayoutEffect(() => {
    const node = root.current
    if (!node || key === null) return
    const place = drawn.current === key ? undefined : places.get(key)
    drawn.current = key
    const leftDown = place?.showing === showing && [...place.tops.values()].some((top) => top > 0)
    const puttingBack = leftDown ? putBack(node, new Map(place.tops)) : null
    const onScroll = (event: Event) => { if (!puttingBack?.heard(event)) remember(key, showing, node, event.target) }
    node.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll, true)
      puttingBack?.end()
    }
  }, [key, showing])

  // No box of its own: the tab's view is laid out by the pane, as it is without this.
  return <div ref={root} className="contents">{children}</div>
}
