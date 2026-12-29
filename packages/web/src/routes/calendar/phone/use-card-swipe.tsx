import type { Markable } from "../model"
import { SwipeReveal } from "./swipe-reveal"
import { useSwipeComplete } from "./use-swipe-complete"
import { useSwipeDone } from "./use-swipe-done"

/** A phone marks a card done by swiping it, as well as from its sheet: the card's touch handlers, and what to draw behind it
 *  while it moves. With no `target` there is neither. */
export function useCardSwipe(todoId: string | undefined, target: Markable | null, title: string) {
  const { drag, props } = useSwipeComplete(target !== null, useSwipeDone(todoId, target, title))
  return { props, reveal: drag && <SwipeReveal {...drag} /> }
}
