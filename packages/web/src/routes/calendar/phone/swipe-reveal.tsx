import { Check } from "@/components/ui/icon"
import type { SwipeDrag } from "./use-swipe-complete"

/** What a swiped card uncovers: what letting go will do, and, once far enough, that it will. The card's sheet has the same
 *  action as a button, so this says nothing to a screen reader. */
export const SwipeReveal = ({ way, armed }: SwipeDrag) => (
  <span aria-hidden className="cal-swipe" data-testid="swipe-reveal" data-way={way} data-armed={armed ? "" : undefined}>
    <Check size={14} />
    Mark done
  </span>
)
