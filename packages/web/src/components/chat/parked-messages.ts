import type { Message } from '@/lib/conversations'
import type { QueuedMessage } from './use-session-queue'

/* Where a message that waits for the running turn sits in the transcript.
 *
 * The gateway logs a message when it accepts it, but the engine reads it only
 * when the turn ahead of it ends, and that turn keeps writing (tool calls, its
 * final answer) after the message was sent. Shown where it was appended, the
 * message would sit inside the turn it waits behind, above that turn's answer.
 * So it waits below the turn instead, in queue order, and moves into the thread
 * when the turn that reads it starts, which is where the gateway now stores it
 * too: transcript order is delivery order, live and after a reload. */

/** The thread, and the messages waiting below it in the order they will be read. */
export function splitParkedMessages(
  messages: Message[],
  byMessageId: ReadonlyMap<string, QueuedMessage>,
): { thread: Message[]; parked: Message[] } {
  if (byMessageId.size === 0 && !messages.some((m) => m.behindTurn)) return { thread: messages, parked: [] }
  const thread: Message[] = []
  const parked: Array<{ message: Message; position: number; index: number }> = []
  messages.forEach((message, index) => {
    // Its turn has started: a queue read that still lists it as pending is stale.
    const queued = message.turnStarted ? undefined : byMessageId.get(message.id)
    if (queued) parked.push({ message, position: queued.position, index })
    // Sent from here and not yet acknowledged as a queue row: after the rows that are.
    else if (message.behindTurn) parked.push({ message, position: Number.POSITIVE_INFINITY, index })
    else thread.push(message)
  })
  if (parked.length === 0) return { thread: messages, parked: [] }
  parked.sort((a, b) => a.position - b.position || a.index - b.index)
  return { thread, parked: parked.map((entry) => entry.message) }
}

/**
 * A turn started that reads `deliveredIds`: move those messages to the end of
 * the list, before anything the turn writes, and mark them started so nothing
 * holds them below a turn again.
 *
 * `localIdFor` maps a canonical id to the optimistic id this view minted for the
 * same send. A send whose request has not answered yet is known by neither, so
 * the oldest message still waiting behind a turn, and not yet acknowledged under
 * another id, stands in for each id this view cannot find: the gateway reads
 * waiting messages in the order they were sent.
 *
 * Returns the same array when nothing changes.
 */
export function placeStartedTurnMessages(
  messages: Message[],
  deliveredIds: readonly string[],
  localIdFor: ReadonlyMap<string, string>,
): Message[] {
  if (deliveredIds.length === 0) return messages
  const wanted = deliveredRows(messages, deliveredIds, localIdFor)
  if (wanted.size === 0) return messages
  const kept = messages.filter((m) => !wanted.has(m.id))
  const moved = messages.filter((m) => wanted.has(m.id))
  const unchanged = moved.every((m, i) => !m.behindTurn && m.turnStarted && messages[kept.length + i] === m)
  if (unchanged) return messages
  return [...kept, ...moved.map(({ behindTurn: _held, ...rest }) => ({ ...rest, turnStarted: true }))]
}

/** The ids in `messages` of the rows a starting turn reads (see placeStartedTurnMessages). */
function deliveredRows(messages: Message[], deliveredIds: readonly string[], localIdFor: ReadonlyMap<string, string>): Set<string> {
  const present = new Set(messages.map((m) => m.id))
  const wanted = new Set<string>()
  let unmatched = 0
  for (const id of deliveredIds) {
    const local = localIdFor.get(id)
    if (present.has(id)) wanted.add(id)
    else if (local && present.has(local)) wanted.add(local)
    else unmatched += 1
  }
  // A send already acknowledged under another id is waiting for that id's turn, not this one.
  const acknowledged = new Set(localIdFor.values())
  const standIns = messages.filter((m) => m.behindTurn && !wanted.has(m.id) && !acknowledged.has(m.id)).slice(0, unmatched)
  for (const message of standIns) wanted.add(message.id)
  return wanted
}
