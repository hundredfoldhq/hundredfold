import { useCallback, useEffect, useState } from "react"

/* How far a reply steps in, where it stops, and the line that ties it to the comment it answers. Each level moves in
 * one step, measured from one bubble's edge to the next: 24px, or 18px on a phone (the 700px breakpoint the rest of Todo
 * detail uses): enough for a reply's avatar to clear the line that comes down from its parent's, and no more, so a long
 * exchange keeps its width. Once another step would leave a bubble narrower than narrowestBubble, the step stops growing,
 * and a reply from there says who it answers (a reply above that point says it by where it sits). The depth itself is not
 * limited. */

export const REPLY_STEP = 24
export const REPLY_STEP_PHONE = 18
export const PHONE_QUERY = "(max-width: 700px)"
/** The least room a bubble is left in a list `width` px wide: over half of it, between 215px and 360px. */
export function narrowestBubble(width: number): number {
  return Math.max(215, Math.min(360, Math.round(width * 0.55)))
}
/** The avatar that hangs left of every bubble, the gap after it, and how far down it sits: level with the header's line. */
export const AVATAR_SIZE = 20
export const AVATAR_GAP = 8
export const AVATAR_TOP = 8
/** What the avatar and its gap take from a bubble's width. */
export const AVATAR_COLUMN = AVATAR_SIZE + AVATAR_GAP

export interface ThreadGeometry {
  /** Px a reply moves in per level. */
  step: number
  /** The deepest level that is still stepped in; deeper ones stand at its indent. Infinity until the list is measured. */
  maxDepth: number
}

/** What a list `width` px wide allows at `step` px per level: the deepest level whose bubble keeps at least narrowestBubble of it. */
export function geometryFor(width: number | null, step: number): ThreadGeometry {
  if (!width || width <= 0) return { step, maxDepth: Number.POSITIVE_INFINITY }
  return { step, maxDepth: Math.max(0, Math.floor((width - AVATAR_COLUMN - narrowestBubble(width)) / step)) }
}

/** The indent of a bubble `depth` levels down, in px. */
export function indentOf(depth: number, geometry: ThreadGeometry): number {
  return Math.min(depth, geometry.maxDepth) * geometry.step
}

/** Whether a reply is past the point where the step stopped, so its position no longer says whom it answers. */
export function stepStopped(depth: number, geometry: ThreadGeometry): boolean {
  return depth > geometry.maxDepth
}

/** Where the line from a comment `depth` levels down runs, in px: under the middle of its avatar. */
export function lineOf(depth: number, geometry: ThreadGeometry): number {
  return indentOf(depth, geometry) + AVATAR_SIZE / 2
}

export interface ReplyLines {
  /** The levels whose line runs the whole height of this row, on its way to a reply further down. */
  passing: number[]
  /** Whether a line turns in to this reply. Not where the step has stopped: there is nowhere to turn in to. */
  joins: boolean
  /** Whether a line leaves this reply's own avatar for the replies under it. */
  starts: boolean
}

/** The lines beside each reply, for replies in reading order (each directly followed by its own replies).
 *  A level's line comes down from a comment and ends at the last reply to it. */
export function replyLines(depths: number[], geometry: ThreadGeometry): ReplyLines[] {
  const out: ReplyLines[] = new Array(depths.length)
  // Read from the bottom: which levels have a reply further down under the same comment.
  let below: number[] = []
  for (let i = depths.length - 1; i >= 0; i -= 1) {
    const depth = depths[i]
    below = below.filter((level) => level <= depth)
    out[i] = {
      passing: below.filter((level) => level <= geometry.maxDepth).map((level) => level - 1),
      joins: depth <= geometry.maxDepth,
      starts: depth < geometry.maxDepth && (depths[i + 1] ?? 0) > depth,
    }
    if (below[below.length - 1] !== depth) below.push(depth)
  }
  return out
}

function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches)
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const query = window.matchMedia(PHONE_QUERY)
    const update = () => setPhone(query.matches)
    update()
    query.addEventListener?.("change", update)
    return () => query.removeEventListener?.("change", update)
  }, [])
  return phone
}

/** The geometry of the list the returned ref is attached to, followed as the pane resizes. A zero width (a hidden tab, a test DOM) counts as not measured. */
export function useThreadGeometry(): [(element: HTMLElement | null) => void, ThreadGeometry] {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  const phone = usePhone()
  const ref = useCallback((next: HTMLElement | null) => setElement(next), [])
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver((entries) => {
      const measured = entries[entries.length - 1]?.contentRect.width ?? 0
      if (measured > 0) setWidth(measured)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [ref, geometryFor(width, phone ? REPLY_STEP_PHONE : REPLY_STEP)]
}
