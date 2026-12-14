import { useEffect, useRef } from 'react'
import { readAnchorFromDom, type ReadAnchor } from './transcript-virtualizer'
import { distanceFromBottom, STICK_THRESHOLD_PX } from '@/hooks/stick-geometry'

/**
 * Bring the reader's row back when a thread that stayed mounted is shown again.
 *
 * On a phone, going back to the chat list does not unmount the thread, it only
 * display-hides it, and a hidden scroller has no box: it reports `scrollTop` 0
 * and a height of 0 and its rows have nothing to lay out against. The browser may
 * or may not give the offset back on show, and the content that comes back does
 * not have to be what was left. So the position is kept as a row while the thread
 * is on screen — the only time it can be read — and put back the moment the
 * scroller has a height again.
 *
 * Only a reader who was reading is restored. One who was following the bottom
 * is pinned there by the stick-to-bottom hook, and putting them back on the row
 * they were last on would undo the messages that arrived while it was hidden.
 * A reader who touches the scroller during the few frames it takes a windowed
 * row to mount owns the position from then on.
 */

/** Frames to wait for a windowed row to mount before giving up on it. */
const REVEAL_RETRY_FRAMES = 12

const READER_INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

interface Kept {
  anchor: ReadAnchor
  /** Whether the reader was following the bottom when this was taken. */
  atBottom: boolean
}

/** The reader's position, kept fresh while the scroller has a height to read it from. */
function keepReadPosition(node: HTMLDivElement): { current: () => Kept | null; refresh: () => void; dispose: () => void } {
  let kept: Kept | null = null
  let frame = 0
  const take = () => {
    frame = 0
    if (node.clientHeight === 0) return
    const anchor = readAnchorFromDom(node)
    kept = anchor ? { anchor, atBottom: distanceFromBottom(node) <= STICK_THRESHOLD_PX } : null
  }
  const refresh = () => { if (!frame && node.clientHeight > 0) frame = requestAnimationFrame(take) }
  node.addEventListener('scroll', refresh, { passive: true })
  refresh()
  return {
    current: () => kept,
    refresh,
    dispose: () => {
      node.removeEventListener('scroll', refresh)
      if (frame) cancelAnimationFrame(frame)
    },
  }
}

/** Aims at the row on each frame until it is mounted, then stops; the reader's own input stops it too. */
function reapplyUntilMounted(node: HTMLDivElement, align: (anchor: ReadAnchor) => boolean): { start: (anchor: ReadAnchor) => void; cancel: () => void; dispose: () => void } {
  let retry = 0
  const cancel = () => { if (retry) { cancelAnimationFrame(retry); retry = 0 } }
  const attempt = (anchor: ReadAnchor, tries: number) => {
    retry = 0
    if (align(anchor) || tries >= REVEAL_RETRY_FRAMES) return
    retry = requestAnimationFrame(() => attempt(anchor, tries + 1))
  }
  for (const type of READER_INPUTS) node.addEventListener(type, cancel, { passive: true })
  return {
    start: (anchor) => { cancel(); attempt(anchor, 0) },
    cancel,
    dispose: () => {
      cancel()
      for (const type of READER_INPUTS) node.removeEventListener(type, cancel)
    },
  }
}

export function useRestoreOnReveal(
  node: HTMLDivElement | null,
  /** Puts `anchor`'s row back under its pixel. False while it cannot be found yet. */
  align: (node: HTMLDivElement, anchor: ReadAnchor) => boolean,
): void {
  const alignRef = useRef(align)
  alignRef.current = align

  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return
    const position = keepReadPosition(node)
    const reapply = reapplyUntilMounted(node, (anchor) => alignRef.current(node, anchor))
    let hidden = node.clientHeight === 0
    const size = new ResizeObserver(() => {
      const nowHidden = node.clientHeight === 0
      if (nowHidden === hidden) { position.refresh(); return }
      hidden = nowHidden
      if (nowHidden) { reapply.cancel(); return }
      const left = position.current()
      if (left && !left.atBottom) reapply.start(left.anchor)
    })
    size.observe(node)
    if (node.firstElementChild) size.observe(node.firstElementChild)
    return () => {
      size.disconnect()
      position.dispose()
      reapply.dispose()
    }
  }, [node])
}
