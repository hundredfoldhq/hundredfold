/**
 * Where the reader is relative to the bottom of a transcript, as arithmetic.
 *
 * Separate from the hook that acts on it because these are the only parts of
 * stick-to-bottom with no DOM, no React and no state — the answers everything
 * else in the transcript's scroll behaviour is phrased in terms of.
 */

/** Within this many px of the bottom counts as "at bottom" (engage follow). */
export const STICK_THRESHOLD_PX = 56

/** How far up a following reader drifts before they have left the bottom: a
 *  resting finger or a sideways trackpad swipe moves a few pixels by itself. */
export const DETACH_SLOP_PX = 8

type Metrics = { scrollHeight: number; scrollTop: number; clientHeight: number }

/** Distance in px from the current scroll position to the very bottom (0 = pinned). */
export function distanceFromBottom(el: Metrics): number {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight)
}

/** Whether auto-follow should be engaged for a given distance from the bottom. */
export function shouldFollow(distance: number, threshold: number = STICK_THRESHOLD_PX): boolean {
  return distance <= threshold
}

/**
 * Whether auto-follow is engaged after a scroll event that moved the position.
 *
 * Re-engaging takes a move TOWARD the bottom: an event that changes the position
 * without changing the gap is compensation — a fold anchoring, the browser
 * clamping a shrink — and compensation carries no intent to follow.
 *
 * Releasing it takes more than `DETACH_SLOP_PX` of `climbed`, the reader's own
 * upward travel since the last pin. The gap alone would not do: it also holds
 * whatever content arrived in between, so a follower who has climbed no further
 * than that keeps following whichever way the gap went.
 */
export function followAfterScroll(dist: number, prevDist: number, following: boolean, threshold: number, climbed: number): boolean {
  if (following && climbed <= DETACH_SLOP_PX) return true
  if (dist > prevDist) return false
  if (dist < prevDist) return shouldFollow(dist, threshold)
  return following
}

/**
 * A follower's net upward travel since the view was last at the bottom, after a
 * scroll of theirs from `from` to `to`. A reader who has left has none to count,
 * so one who catches up by hand starts afresh, as a pin does.
 */
export function climbAfter(climb: number, following: boolean, from: number, to: number, dist: number): number {
  if (!following || dist < 1) return 0
  return Math.max(0, climb + from - to)
}

/** Whether the jump arrow is due. A follower's gap closes at the next pin, so only a detached reader is offered it. */
export function offersJump(following: boolean, dist: number, threshold: number): boolean {
  return !following && !shouldFollow(dist, threshold)
}

/** New messages accumulated while detached (current count − count when last caught up), ≥ 0. */
export function unreadDelta(currentCount: number, seenCount: number): number {
  return Math.max(0, currentCount - seenCount)
}
