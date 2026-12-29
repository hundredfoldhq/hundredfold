import { AVATAR_SIZE, AVATAR_TOP, indentOf, lineOf, type ThreadGeometry } from "./thread-geometry"

/* The line that says "reply": thin and grey, down from the middle of a comment's avatar and round
 * a corner to each reply's. Drawn row by row, each piece the full height of its row, so the rows
 * carry no gap between them, and placed on whole px, so the pieces still meet at 125% or 150% scaling.
 * Opaque, because two pieces can overlap. Decoration only: a screen
 * reader is told whom a reply answers in words (comment-entry.tsx). */

/** The clear space between a line and an avatar. */
const CLEAR = 3
const LINE = "pointer-events-none absolute border-[color-mix(in_oklab,var(--text-primary)_30%,var(--bg))]"

/** From under a comment's own avatar to the bottom of its row. `top` is where its entry starts in the row. */
export function StartLine({ depth, top, geometry }: { depth: number; top: number; geometry: ThreadGeometry }) {
  return (
    <span
      aria-hidden
      data-thread-line="start"
      className={`${LINE} bottom-0 border-l-[1.5px]`}
      style={{ left: lineOf(depth, geometry), top: top + AVATAR_TOP + AVATAR_SIZE + CLEAR }}
    />
  )
}

/** Past a row, on the way to a later reply. */
export function PassingLine({ depth, geometry }: { depth: number; geometry: ThreadGeometry }) {
  return <span aria-hidden data-thread-line="passing" className={`${LINE} inset-y-0 border-l-[1.5px]`} style={{ left: lineOf(depth, geometry) }} />
}

/** Down into a row and round to what stands one step in, `at` px down. */
export function JoinLine({ depth, at, geometry }: { depth: number; at: number; geometry: ThreadGeometry }) {
  const left = lineOf(depth, geometry)
  return (
    <span
      aria-hidden
      data-thread-line="join"
      className={`${LINE} top-0 rounded-bl-[9px] border-b-[1.5px] border-l-[1.5px]`}
      style={{ left, width: indentOf(depth + 1, geometry) - CLEAR - left, height: at }}
    />
  )
}
