import { useMemo } from "react"
import type { ChatBlock } from "@/lib/blocks"
import { parseDecisionWire } from "@/lib/decision-wire"
import { DecisionCard } from "./decision-card"

/**
 * A `decision` chat block drawn as the card. The block's payload is the full wire shape at the put and at
 * every patch, so a patch replaces what the card shows with no further request. A payload the card cannot
 * read draws nothing: the message's fallback text is still in the transcript. The card fills the transcript's
 * column, as an exchange card does, so the two share their left and right edges.
 */
export function ChatDecisionBlock({ block }: { block: ChatBlock }) {
  // One object per payload, so the card can tell a live patch from its own re-render.
  const decision = useMemo(() => parseDecisionWire(block.payload), [block.payload])
  if (!decision) return null
  return (
    <div className="w-full min-w-0" data-block-id={block.id} data-block-type="decision">
      <DecisionCard decision={decision} surface="chat" />
    </div>
  )
}
