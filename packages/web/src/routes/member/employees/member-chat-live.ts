import type { ChatDeltaEvent } from "@hundredfold/gateway-events"
import { addPlacedText, deltaPlace, type StreamPosition } from "@/hooks/live-stream-join"

/* The words of a running turn as a member's socket brings them (`chat:delta`), joined by the same rules the operator's live chat uses
 * (`live-stream-join`): each text block is placed by its `streamBlock` and `offset`, a snapshot replaces its block whole, and an error
 * is said as it is. The stored message replaces all of this when the turn ends (`superseded`). */

/** One text block of the turn: where its words sit, so a delta already shown is not shown twice. */
export interface LiveBlock { block: number; text: string; pos: StreamPosition | null }

export interface LiveWords {
  blocks: LiveBlock[]
  error: string | null
  /** When the last delta of this turn was heard, to tell a read that came after it. */
  lastDeltaAt: number
}

export const NO_WORDS: LiveWords = { blocks: [], error: null, lastDeltaAt: 0 }

/** A block number no delta carries: where words that were not placed go. */
const UNPLACED = -1

/** One block after a text delta (or a snapshot): the chunk added where it says it goes, or the block replaced whole. */
function blockAfter(own: LiveBlock | undefined, delta: ChatDeltaEvent): LiveBlock {
  const place = deltaPlace(delta as unknown as Record<string, unknown>)
  if (!place) return delta.type === "text_snapshot" ? { block: UNPLACED, text: delta.content, pos: null } : { block: UNPLACED, text: (own ? own.text : "") + delta.content, pos: null }
  if (delta.type === "text_snapshot") return { block: place.block, text: delta.content, pos: { block: place.block, start: 0, missing: 0 } }
  // A block this view has not seen the start of (opened mid-turn, or a frame missed) begins where its first words say they do.
  const added = addPlacedText(own ? own.text : "", own ? own.pos : null, place, delta.content)
  return { block: place.block, text: added.text, pos: added.pos }
}

/** The words after one more delta: its chunk added to its block, or the block replaced whole by a snapshot. */
export function withDelta(words: LiveWords, delta: ChatDeltaEvent, now: number): LiveWords {
  if (delta.type === "error") return { ...words, error: delta.content, lastDeltaAt: now }
  const place = deltaPlace(delta as unknown as Record<string, unknown>)
  const at = place?.block ?? UNPLACED
  const index = words.blocks.findIndex((one) => one.block === at)
  const next = blockAfter(index === -1 ? undefined : words.blocks[index], delta)
  const blocks = words.blocks.slice()
  if (index === -1) blocks.push(next)
  else blocks[index] = next
  return { blocks, error: words.error, lastDeltaAt: now }
}

/** The text of a block as it is shown: one whose head this view never received says so. */
export const shownText = (block: LiveBlock): string => (block.pos && block.pos.missing > 0 ? `… ${block.text}` : block.text)

const RUNNING = new Set(["running", "waiting"])
export const isRunning = (status: string): boolean => RUNNING.has(status)

interface Read {
  /** When the read that gave `chat` and `messages` was sent. */
  readStartedAt: number
  chat: { status: string }
  messages: Array<{ role: string; content: string }>
}

/**
 * Whether what is stored now already says what the live words say, so they are dropped in the same render the stored words appear in:
 * a read sent after the last delta that finds the chat no longer running holds the whole turn; one that finds it running holds a block
 * once the block has ended, which it shows as the same words.
 */
export function superseded(words: LiveWords, read: Read | undefined): LiveWords {
  if (!read || words.blocks.length === 0 && !words.error) return words
  if (!isRunning(read.chat.status) && read.readStartedAt > words.lastDeltaAt) return NO_WORDS
  const stored = new Set(read.messages.filter((message) => message.role === "assistant").map((message) => message.content.trim()))
  const blocks = words.blocks.filter((block) => block.pos?.missing || !stored.has(block.text.trim()))
  return blocks.length === words.blocks.length ? words : { ...words, blocks }
}
