import { useCallback, useRef } from 'react'
import { measureElement as measureRowElement, useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import type { MessageItem, RenderGroup } from './chat-messages'
import { restoreVisibleAnchor, type ScrollAnchor } from '@/lib/scroll-anchor'
import { exchangeKey } from './exchange'
import {
  dropHeldScrollAdjustment,
  holdScrollAdjustment,
  touchScrollLive,
  useTouchScrollPhase,
} from './touch-scroll-phase'

/**
 * Windowing for the chat transcript.
 *
 * The virtual row is a `RenderGroup`, not a message: the transcript renders
 * through fold regions, and a fold owns one animating height for the whole run
 * of evidence inside it. Virtualising its children would fight that animation,
 * so a fold is ONE item — and one item is all it costs, because a windowed
 * transcript tells a FOLDED region to drop its evidence rather than mount it.
 * That matters more than the windowing itself on a long single turn: a whole
 * turn of work is one group, so the window alone would still mount every row.
 *
 * Two things the sidebar's virtual list gets away with and this one cannot:
 *  · `getItemKey` must be a stable group id. Prepending an older page shifts
 *    every index, and an index-keyed measurement cache would then describe the
 *    wrong rows — anchoring lands wrong and the reader jumps.
 *  · Anchoring after that prepend must go through the virtualizer's own offsets.
 *    The anchored row is 100 rows above the window by then, so it is unmounted
 *    and has no rect to measure.
 *
 * The gap above the virtual block — the header padding, plus whatever the
 * transcript renders in front of it — HAS to be declared as `scrollMargin`.
 * Every offset this module compares is a difference between two of the
 * virtualizer's own numbers, where a constant shift cancels; the comparison that
 * decides whether a re-measured row sits above the reader is not one of those.
 * It tests the row's own `start`, which is spacer coordinates, against the
 * scroller's real `scrollTop`. Undeclared, those are two coordinate systems off
 * by exactly that gap, and every row in the top ~80px of the viewport reads as
 * one above the reader and takes a scroll correction the reader watches happen.
 * Rows are positioned at `start - scrollMargin`, so declaring it moves nothing.
 */

/** Below this many rows the transcript renders every one of them, as it always has. */
export const VIRTUALIZE_THRESHOLD = 50

/** Rows kept mounted beyond the visible window, each side. */
const OVERSCAN = 8

/** Resting heights, in px. Wrong is fine — every mounted row re-measures. */
const PLAIN_MESSAGE_SIZE = 140
const TOOL_ROW_SIZE = 56
/** A collapsed exchange card: its header band and one line. */
const EXCHANGE_SIZE = 92
const BURST_SIZE = 72
/** A fold rests closed: its summary line plus the inset above it. */
const FOLDED_REGION_SIZE = 56

function estimateItemSize(item: MessageItem): number {
  switch (item.kind) {
    case 'tool-group': return TOOL_ROW_SIZE
    case 'exchange': return EXCHANGE_SIZE
    case 'todo-burst': return BURST_SIZE
    default: return PLAIN_MESSAGE_SIZE
  }
}

export function estimateGroupSize(group: RenderGroup): number {
  return group.kind === 'fold' ? FOLDED_REGION_SIZE : estimateItemSize(group.item)
}

function itemKey(item: MessageItem): string {
  switch (item.kind) {
    case 'message': return item.msg.id || `i${item.index}`
    case 'exchange': return exchangeKey(item.exchange)
    default: return item.msgs[0].id || `i${item.startIndex}`
  }
}

/** Stable across prepends, appends and streaming — never derived from the index. */
export function groupKey(group: RenderGroup): string {
  return group.kind === 'fold' ? `fold-${group.id}` : `plain-${itemKey(group.item)}`
}

export type TranscriptVirtualizer = Virtualizer<HTMLDivElement, Element>

/**
 * A row's height, as long as the scrollport it sits in is on screen.
 *
 * On a phone the thread stays mounted when the reader goes back to the chat list
 * and is only display-hidden. Every row then reports a size of 0, and taking
 * those as measurements throws away what the transcript had learned about its
 * own heights: the total shrinks, the rows above the reader collapse to nothing
 * and the same `scrollTop` points at different content when the pane returns.
 * A scrollport with no height has nothing to measure, so a row that reports
 * nothing there keeps the size it already had.
 */
export function measureWhileShown(
  element: Element,
  entry: ResizeObserverEntry | undefined,
  instance: TranscriptVirtualizer,
): number {
  const size = measureRowElement(element, entry, instance)
  if (size > 0 || instance.scrollElement?.clientHeight !== 0) return size
  const known = instance.measurementsCache[Number((element as HTMLElement).dataset.index)]
  return known ? known.size : size
}

/**
 * Which virtualizers have a deliberate scroll of ours in flight.
 *
 * A `scrollToIndex` does not write once. The virtualizer re-issues it from its
 * own rAF until the target holds still — for up to five seconds — and a scroll
 * write scheduled from a rAF lands after the browser has painted the frame the
 * reader is already looking at. That is the jump. It is also how those retries
 * drag back a reader who has scrolled away in the meantime: they never ask who
 * owns the position. Holding a bottom that keeps moving as rows measure belongs
 * to `transcript-open`'s settle window, which re-targets BEFORE paint, so the
 * only write taken here is the one `scrollTranscriptTo` is making right now.
 *
 * The virtualizer's own resize compensation still passes: it arrives with an
 * `adjustments` term, and its whole job is holding a row under the same pixel
 * while something above it re-measures. That one never travels. It does wait,
 * though, when the reader is mid-flick — see `touch-scroll-phase.ts`.
 */
const scrolling = new WeakSet<object>()

/** Where the last write left the scroller, per virtualizer — see `takeTranscriptWriteTop`. */
const writtenTop = new WeakMap<object, number>()

function transcriptScrollTo(
  offset: number,
  { adjustments = 0, behavior }: { adjustments?: number; behavior?: ScrollBehavior },
  instance: TranscriptVirtualizer,
): void {
  const el = instance.scrollElement
  if (!el) return
  const deliberate = scrolling.has(instance)
  if (adjustments === 0 && !deliberate) return
  // A re-measure correction landing mid-flick is what the list going sticky
  // looks like: assigning `scrollTop` ends WebKit's momentum on the spot. It
  // waits for the glide instead. A deliberate scroll never waits — that one the
  // reader asked for, and it supersedes anything still being held.
  if (!deliberate && touchScrollLive(el)) {
    holdScrollAdjustment(el, adjustments, (total) => {
      el.scrollTo?.({ top: el.scrollTop + total })
      writtenTop.set(instance, el.scrollTop)
    })
    return
  }
  dropHeldScrollAdjustment(el)
  el.scrollTo?.({ top: offset + adjustments, behavior })
  // A smooth scroll has not moved yet, so there is no landing position to record.
  if (behavior !== 'smooth') writtenTop.set(instance, el.scrollTop)
}

/**
 * Take where the transcript's last scroll write left the scroller, if it made one.
 *
 * A scroll event that finds the scroller exactly there is that write being
 * reported back, not the reader moving — and the resize compensation above fires
 * dozens of times while a windowed transcript measures itself on open. Read as
 * user intent, those are what detach a reader who never touched anything.
 *
 * Spent once given, because a write reports once. Left standing it would also
 * swallow a later scroll that happened to land on the same pixel, and for a
 * transcript that pixel is the bottom — the one place being misread costs follow.
 */
export function takeTranscriptWriteTop(virtualizer: TranscriptVirtualizer): number | undefined {
  const top = writtenTop.get(virtualizer)
  writtenTop.delete(virtualizer)
  return top
}

/** Scroll the transcript deliberately. For the length of this call, and only then,
 *  a write reaching the scroller is ours; everything else there is a retry. */
export function scrollTranscriptTo(
  virtualizer: TranscriptVirtualizer,
  scroll: (virtualizer: TranscriptVirtualizer) => void,
): void {
  scrolling.add(virtualizer)
  try {
    scroll(virtualizer)
  } finally {
    scrolling.delete(virtualizer)
  }
}

export function useTranscriptVirtualizer(
  groups: RenderGroup[],
  keys: string[],
  enabled: boolean,
  getScrollElement: () => HTMLDivElement | null,
  /** How far the virtual block starts below the scrollport's top. */
  scrollMargin: number,
): TranscriptVirtualizer {
  // Read through a ref: the key extractor's identity invalidates the whole
  // measurement pass, and a fresh closure per render would rebuild it on every
  // streaming token.
  const keysRef = useRef(keys)
  keysRef.current = keys
  useTouchScrollPhase(getScrollElement)
  return useVirtualizer({
    count: enabled ? groups.length : 0,
    enabled,
    getScrollElement,
    estimateSize: (index) => estimateGroupSize(groups[index]),
    getItemKey: useCallback((index: number) => keysRef.current[index], []),
    overscan: OVERSCAN,
    scrollMargin,
    scrollToFn: transcriptScrollTo,
    measureElement: measureWhileShown,
  })
}

/**
 * Where the reader is, expressed in the virtualizer's coordinates.
 *
 * `start` is the anchored group's own offset. Restoring compares it against the
 * same group's offset after the prepend, so the answer is exact even though the
 * inserted rows are still estimates: what a row's estimate decides is where the
 * row gets painted, and both readings come from that same bookkeeping.
 */
export interface VirtualAnchor {
  key: string
  start: number
  /** Set once the coarse scroll has run, so it runs exactly once per page. */
  coarseApplied?: boolean
}

/** Anchor on the topmost mounted group still intersecting the scrollport. */
export function captureVirtualAnchor(
  node: HTMLDivElement,
  virtualizer: TranscriptVirtualizer,
  keys: string[],
): VirtualAnchor | null {
  const containerTop = node.getBoundingClientRect().top
  for (const row of node.querySelectorAll<HTMLElement>('[data-index]')) {
    if (row.getBoundingClientRect().bottom < containerTop) continue
    const index = Number(row.dataset.index)
    const key = keys[index]
    const start = virtualizer.getOffsetForIndex(index, 'start')?.[0]
    return key !== undefined && start !== undefined ? { key, start } : null
  }
  return null
}

/**
 * Where the reader left a transcript, in terms that survive a re-measure: the
 * topmost visible row's key, and how far below the scrollport's top edge that
 * row began. The saved `scrollTop` is a number in the coordinates of whatever
 * heights were true when it was read; reopening enters every unmeasured row at
 * its estimate, and anything above the rows that has changed since — a tab strip
 * that appeared under the header, a banner — moves every one of them. The same
 * number lands on other content. A key and an offset do not.
 *
 * A windowed transcript names the row by its group (`data-group-key`); a plain
 * one by its message (`data-message-id`), because it has no groups to name.
 * `attribute` says which, and an anchor only restores a transcript that can
 * find its key under that attribute.
 */
export interface ReadAnchor {
  key: string
  offset: number
  /** The DOM attribute carrying `key`. Absent means the windowed group key. */
  attribute?: typeof GROUP_KEY_ATTRIBUTE | typeof MESSAGE_KEY_ATTRIBUTE
}

/** Names the virtual row's group in the DOM, so a reader of the DOM (the route,
 *  saving a position as the reader leaves) can take an anchor without the
 *  virtualizer or the keys in hand. */
export const GROUP_KEY_ATTRIBUTE = 'data-group-key'

/** Names a message row in a transcript that is not windowed. */
export const MESSAGE_KEY_ATTRIBUTE = 'data-message-id'

function anchorAttribute(anchor: ReadAnchor): string {
  return anchor.attribute ?? GROUP_KEY_ATTRIBUTE
}

/** The topmost row still intersecting the scrollport, as an anchor: a windowed
 *  group where the transcript is windowed, else a message. Null when no row
 *  carries either attribute. */
export function readAnchorFromDom(node: HTMLElement): ReadAnchor | null {
  const containerTop = node.getBoundingClientRect().top
  for (const attribute of [GROUP_KEY_ATTRIBUTE, MESSAGE_KEY_ATTRIBUTE] as const) {
    for (const row of node.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom < containerTop) continue
      const key = row.getAttribute(attribute)
      if (!key) return null
      return { key, offset: rect.top - containerTop, ...(attribute === GROUP_KEY_ATTRIBUTE ? {} : { attribute }) }
    }
  }
  return null
}

/**
 * Put a plain transcript's row back under the pixel the reader left it at.
 * Every row of a transcript that is not windowed is mounted at its real height,
 * so one write is exact. True once the row was found, whether or not it had to
 * move; false when it no longer exists, and the caller falls back to `scrollTop`.
 */
export function alignMessageAnchor(node: HTMLElement, anchor: ReadAnchor): boolean {
  if (anchorAttribute(anchor) !== MESSAGE_KEY_ATTRIBUTE) return false
  const target = Array.from(node.querySelectorAll<HTMLElement>(`[${MESSAGE_KEY_ATTRIBUTE}]`))
    .find((row) => row.getAttribute(MESSAGE_KEY_ATTRIBUTE) === anchor.key)
  if (!target) return false
  const drift = target.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset
  if (Math.abs(drift) > 0.5) node.scrollTop += drift
  return true
}

/**
 * Put the reader's row back where it was left, coarsely: through the virtualizer,
 * to the row's own offset as the virtualizer currently counts it. Rows above it
 * are still estimates, which is exactly why this is only the first of two steps —
 * `alignReadAnchor` settles it against the row's real rect once it has mounted.
 * False when the group no longer exists.
 */
export function restoreReadAnchor(
  virtualizer: TranscriptVirtualizer,
  keys: string[],
  anchor: ReadAnchor,
): boolean {
  if (anchorAttribute(anchor) !== GROUP_KEY_ATTRIBUTE) return false
  const index = keys.indexOf(anchor.key)
  if (index < 0) return false
  const start = virtualizer.getOffsetForIndex(index, 'start')?.[0]
  if (start === undefined) return false
  scrollTranscriptTo(virtualizer, (v) => v.scrollToOffset(start - anchor.offset))
  return true
}

/**
 * Hold the row under the pixel the reader left it at, measured off its own rect.
 * True once the row is mounted, whether or not it had to move.
 *
 * While it is not, the first aim was at an estimate: the rows that mounted at the
 * top of the transcript before the scroll landed have since measured, and the
 * row the reader left moved further from the top than the first aim thought. It
 * is aimed at again from the offsets as they stand now, and False tells the
 * caller to wait for the commit that follows.
 */
export function alignReadAnchor(
  node: HTMLDivElement,
  virtualizer: TranscriptVirtualizer,
  keys: string[],
  anchor: ReadAnchor,
): boolean {
  if (anchorAttribute(anchor) !== GROUP_KEY_ATTRIBUTE) return false
  const target = Array.from(node.querySelectorAll<HTMLElement>(`[${GROUP_KEY_ATTRIBUTE}]`))
    .find((row) => row.getAttribute(GROUP_KEY_ATTRIBUTE) === anchor.key)
  if (!target) {
    restoreReadAnchor(virtualizer, keys, anchor)
    return false
  }
  const drift = target.getBoundingClientRect().top - node.getBoundingClientRect().top - anchor.offset
  if (Math.abs(drift) > 0.5) scrollTranscriptTo(virtualizer, (v) => v.scrollToOffset(node.scrollTop + drift))
  return true
}

/**
 * Bring the anchored group back into the window. Coarse on purpose: the rows
 * that land in the window on the way there resolve their real heights as they
 * mount, which moves everything below them again — `alignAnchoredRow` is the
 * pass that settles it, off the row's own rect. Returns false when the group no
 * longer exists (regrouping can dissolve one) so the caller can fall back.
 */
export function restoreVirtualAnchor(
  node: HTMLDivElement,
  virtualizer: TranscriptVirtualizer,
  keys: string[],
  anchor: VirtualAnchor,
): boolean {
  const index = keys.indexOf(anchor.key)
  if (index < 0) return false
  const start = virtualizer.getOffsetForIndex(index, 'start')?.[0]
  if (start === undefined) return false
  // Through the virtualizer rather than straight onto `scrollTop`: it has to
  // know the position moved, or the window it renders stays the one it worked
  // out for the old offset and the reader lands among the rows just inserted.
  scrollTranscriptTo(virtualizer, (v) => v.scrollToOffset(node.scrollTop + (start - anchor.start)))
  return true
}

/**
 * Put the anchored message back under the same pixel, measured from the row
 * itself. Returns false while that row is still outside the window, so the
 * caller can wait for the commit that mounts it.
 */
function alignAnchoredRow(
  node: HTMLDivElement,
  virtualizer: TranscriptVirtualizer,
  messageId: string,
  offset: number,
): boolean {
  const target = node.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`)
  if (!target) return false
  const drift = target.getBoundingClientRect().top - node.getBoundingClientRect().top - offset
  if (Math.abs(drift) > 0.5) scrollTranscriptTo(virtualizer, (v) => v.scrollToOffset(node.scrollTop + drift))
  return true
}

export interface AnchorRestore {
  node: HTMLDivElement
  virtualizer: TranscriptVirtualizer
  keys: string[]
  /** Read position measured from the DOM, as the plain path has always taken it. */
  anchor: ScrollAnchor
  /** Its counterpart in virtualizer coordinates, absent on the plain path. */
  virtual: VirtualAnchor | null
}

/**
 * Put the reader back after a prepend, and say whether the anchor is spent.
 *
 * Windowed, it takes two commits: the coarse scroll brings the anchored row back
 * into the window, then the row's own rect settles it exactly — the rows that
 * enter the window on the way there resolve their real heights as they arrive,
 * which moves everything below them again. Returning false in between is what
 * stops the measured-rect fallback from correcting a second time on top of it.
 */
export function applyTranscriptAnchor({ node, virtualizer, keys, anchor, virtual }: AnchorRestore): boolean {
  if (virtual && !virtual.coarseApplied) {
    virtual.coarseApplied = true
    if (restoreVirtualAnchor(node, virtualizer, keys, virtual)) return false
    // The group is gone — regrouping can dissolve one — so fall through to the
    // reading that does not depend on it.
    virtual.key = ''
  }
  if (virtual?.coarseApplied && virtual.key) {
    if (!anchor.id) return true
    return alignAnchoredRow(node, virtualizer, anchor.id, anchor.offset)
  }
  restoreVisibleAnchor(node, anchor)
  return true
}
