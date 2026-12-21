import type { ChatDeltaEvent } from "@hundredfold/gateway-events"
import { addPlacedText, deltaPlace, joinLiveRead, type StreamPosition } from "@/hooks/live-stream-join"
import type { MemberChatLiveWire } from "@/lib/accounts-api"

/* The words of a running turn as a member's socket brings them (`chat:delta`), joined by the same rules the operator's live chat uses
 * (`live-stream-join`): each text block is placed by its `streamBlock` and `offset`, a snapshot replaces its block whole, and an error
 * is said as it is. The stored message replaces all of this when the turn ends (`superseded`). */

/**
 * One text block of the turn: where its words sit, so a delta already shown is not shown twice. `endedAt` is set once its turn is over.
 * `fromRead` is set on a block a read of the running turn put here (the time that read was sent): a later read that finds no turn running lets it go.
 */
export interface LiveBlock { block: number; text: string; pos: StreamPosition | null; endedAt: number | null; fromRead?: number }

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

/**
 * What a read made while the turn ran adds to the words heard: the head of the block being written (the frames of a chat opened mid-turn start
 * where they were sent, and the read supplies what came before), and the turn's earlier text blocks when no frame of them was heard. The deltas
 * and the read are joined as the operator's live chat joins them (`joinLiveRead`): by `streamBlock` and `offset`. A block of a turn that is
 * over is never added to, and the words are not changed by a read that was sent before the block's turn ended.
 */
export function joinRead(words: LiveWords, head: MemberChatLiveWire, readStartedAt: number): LiveWords {
  const index = words.blocks.findIndex((one) => one.block === head.block && one.endedAt === null)
  // The block is known, and is over: this read was sent before the turn ended, and the stored words are on their way.
  if (index === -1 && words.blocks.some((one) => one.block === head.block)) return words
  const blocks = words.blocks.slice()
  const own = blocks[index]
  if (!own) blocks.push({ block: head.block, text: head.text, pos: { block: head.block, start: 0, missing: 0 }, endedAt: null, fromRead: readStartedAt })
  else blocks[index] = withHead(own, head)
  return { ...words, blocks: withEarlier(blocks, head, readStartedAt) }
}

/** The block with the read's text of it joined to what the frames brought, or as it was when the read does not reach back to the head it is missing. */
function withHead(own: LiveBlock, head: MemberChatLiveWire): LiveBlock {
  const joined = own.pos ? joinLiveRead(own.text, own.pos, { block: head.block, text: head.text, messageId: null }) : null
  return joined ? { ...own, ...joined } : own
}

/**
 * The turn's earlier text blocks, put in front of the live one only if none of them was heard (a heard one has its own number, and is shown as it
 * was written). They need numbers no frame carries: between the live block and the one before it.
 */
function withEarlier(blocks: LiveBlock[], head: MemberChatLiveWire, readStartedAt: number): LiveBlock[] {
  const before = head.before ?? []
  if (before.length === 0 || blocks.some((one) => one.block !== head.block && one.endedAt === null)) return blocks
  const at = blocks.findIndex((one) => one.block === head.block && one.endedAt === null)
  const earlier = before.map((text, i): LiveBlock => ({ block: head.block - (before.length - i) / (before.length + 1), text, pos: null, endedAt: null, fromRead: readStartedAt }))
  return [...blocks.slice(0, at), ...earlier, ...blocks.slice(at)]
}

/** A read that finds no turn running lets go of the words an earlier read put here: that turn is over, and the stored message holds them. */
export function withoutReadWords(words: LiveWords, readStartedAt: number): LiveWords {
  const blocks = words.blocks.filter((one) => one.fromRead === undefined || one.fromRead >= readStartedAt)
  return blocks.length === words.blocks.length ? words : { ...words, blocks }
}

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
