import type { ChatDeltaEvent } from "@hundredfold/gateway-events"
import { addPlacedText, deltaPlace, type StreamPosition } from "@/hooks/live-stream-join"

/* The words of a running turn as a member's socket brings them (`chat:delta`), joined by the same rules the operator's live chat uses
 * (`live-stream-join`): each text block is placed by its `streamBlock` and `offset`, a snapshot replaces its block whole, and an error
 * is said as it is. The stored message replaces all of this when the turn ends (`superseded`). */

/** One text block of the turn: where its words sit, so a delta already shown is not shown twice. `endedAt` is set once its turn is over. */
export interface LiveBlock { block: number; text: string; pos: StreamPosition | null; endedAt: number | null }

export interface LiveWords {
  blocks: LiveBlock[]
  error: { text: string; endedAt: number | null } | null
}

export const NO_WORDS: LiveWords = { blocks: [], error: null }

/** A block number no delta carries: where words that were not placed go. */
const UNPLACED = -1

/** One block after a text delta (or a snapshot): the chunk added where it says it goes, or the block replaced whole. */
function blockAfter(own: LiveBlock | undefined, delta: ChatDeltaEvent): LiveBlock {
  const place = deltaPlace(delta as unknown as Record<string, unknown>)
  if (!place) return delta.type === "text_snapshot" ? { block: UNPLACED, text: delta.content, pos: null, endedAt: null } : { block: UNPLACED, text: (own ? own.text : "") + delta.content, pos: null, endedAt: null }
  if (delta.type === "text_snapshot") return { block: place.block, text: delta.content, pos: { block: place.block, start: 0, missing: 0 }, endedAt: null }
  // A block this view has not seen the start of (opened mid-turn, or a frame missed) begins where its first words say they do.
  const added = addPlacedText(own ? own.text : "", own ? own.pos : null, place, delta.content)
  return { block: place.block, text: added.text, pos: added.pos, endedAt: null }
}

/** The words after one more delta: its chunk added to its block, or the block replaced whole by a snapshot. A block of a turn that is over is not added to. */
export function withDelta(words: LiveWords, delta: ChatDeltaEvent): LiveWords {
  if (delta.type === "error") return { ...words, error: { text: delta.content, endedAt: null } }
  const place = deltaPlace(delta as unknown as Record<string, unknown>)
  const at = place ? place.block : UNPLACED
  const index = words.blocks.findIndex((one) => one.block === at && one.endedAt === null)
  const next = blockAfter(index === -1 ? undefined : words.blocks[index], delta)
  const blocks = words.blocks.slice()
  if (index === -1) blocks.push(next)
  else blocks[index] = next
  return { ...words, blocks }
}

/** The turn is over (or this view cannot tell whether it is): its words stay until a read sent after this has arrived. */
export function ended(words: LiveWords, now: number): LiveWords {
  if (!words.blocks.some((block) => block.endedAt === null) && (!words.error || words.error.endedAt !== null)) return words
  return {
    blocks: words.blocks.map((block) => (block.endedAt === null ? { ...block, endedAt: now } : block)),
    error: words.error && words.error.endedAt === null ? { ...words.error, endedAt: now } : words.error,
  }
}

/** The text of a block as it is shown: one whose head this view never received says so. */
export const shownText = (block: LiveBlock): string => (block.pos && block.pos.missing > 0 ? `… ${block.text}` : block.text)

const RUNNING = new Set(["running", "waiting"])
export const isRunning = (status: string): boolean => RUNNING.has(status)

/**
 * Words of a turn that is over are let go once a read SENT after it ended has arrived, since that read holds what was stored. Nothing else
 * drops them: not the status a read returned, and not whether the text matches a stored message, which an earlier reply can.
 */
export function superseded(words: LiveWords, read: { readStartedAt: number } | undefined): LiveWords {
  if (!read) return words
  const stays = (endedAt: number | null) => endedAt === null || read.readStartedAt < endedAt
  const blocks = words.blocks.filter((block) => stays(block.endedAt))
  const error = words.error && stays(words.error.endedAt) ? words.error : null
  return blocks.length === words.blocks.length && error === words.error ? words : { blocks, error }
}
