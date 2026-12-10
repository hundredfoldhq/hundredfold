import type { Message } from '@/lib/conversations'

/**
 * The send lifecycle of the reader's own message, as list transitions.
 *
 * There are three states and only two of them are stored. `pending` and
 * `failed` live on the message as `sendState`; `sent` is their absence, because
 * the resting bubble already is the "sent" signal and a second cue for the
 * default state would sit on every row in the transcript forever.
 */

/**
 * Append the optimistic user message, dropping the failed attempt it replaces.
 *
 * Retry re-sends the failed bubble's own text down the ordinary send path, which
 * mints a fresh id, so without this the failed row would sit stranded beside the
 * new pending one. Superseding it here keeps retry on one send route instead of
 * inventing a second.
 */
export function beginSendMessages(current: Message[], userMsg: Message): Message[] {
  const kept = current.filter((m) => !(m.sendState === 'failed' && m.content === userMsg.content))
  return [...kept, { ...userMsg, sendState: 'pending' as const }]
}

/**
 * Move the failure onto the message that failed.
 *
 * `reason` is the transport error. It is not rendered as copy — the row reads
 * `Not delivered · Retry` — but it is carried rather than discarded so the
 * bubble can surface what actually went wrong on hover.
 */
export function markSendFailed(current: Message[], failedId: string | undefined, reason: string): Message[] {
  if (!failedId) return current
  // Nothing will read a message that never arrived, so it no longer waits behind a turn: it stays where it was typed.
  return current.map((m) => {
    if (m.id !== failedId) return m
    const { behindTurn: _held, ...rest } = m
    return { ...rest, sendState: 'failed' as const, sendError: reason }
  })
}

/**
 * Clear every pending flag: the server has acknowledged the sends.
 *
 * Every one, not the oldest: a turn can answer several messages at once (send
 * now takes the queued ones with it), so one frame per message never comes. A
 * send whose request then fails is still marked failed, by its own id.
 *
 * Returns the identical array when nothing is pending, so the per-frame call
 * this sits behind cannot re-render the transcript on every streamed token.
 */
export function clearPendingSend(current: Message[]): Message[] {
  if (!current.some((m) => m.sendState === 'pending')) return current
  return current.map((m) => (m.sendState === 'pending' ? { ...m, sendState: undefined } : m))
}
