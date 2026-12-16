import type { ChatBlock, JsonValue } from '@/lib/blocks'
import type { Message } from '@/lib/conversations'
import { toolDetailOf } from '@/lib/tool-summary'
import { parseAgentRelay } from './agent-relay'
import { parseTeammateReply } from './teammate-reply'

/**
 * Messages between this chat and another one, read from the transcript.
 *
 * Every send, delegation, spawn, relay, child reply and child error is one
 * "half". Two halves with the same other chat and opposite directions make one
 * exchange; the gateway keeps no request id, so the pairing is by order alone.
 */

export type ExchangeKind = 'dispatch' | 'delegation' | 'spawn' | 'relay' | 'reply' | 'error'

/** How a chat's half ended: replied, or not at all. */
export type ExchangeState = 'replied' | 'waiting' | 'failed' | 'message'

export interface ExchangeHalf {
  /** Stable across renders and older pages: the block's id for a block, else the row's. */
  key: string
  /** The row's position in the transcript. */
  index: number
  direction: 'out' | 'in'
  kind: ExchangeKind
  /** The other chat. A half without one (a legacy row) is never paired. */
  peerId?: string
  /** The other side's name as the row gives it; may be empty. */
  peerName: string
  employee: string
  text: string
  /** The one-line form, when the text's own first line is not the best one (a delegation's title). */
  title?: string
  timestamp: number
  messageId: string
  blockId?: string
  /** A send that was refused, or a child that could not finish. */
  failed?: boolean
  /** An outgoing half that is not waiting although nothing answers it here. */
  settled?: Exclude<ExchangeState, 'waiting'>
  hops?: number
}

export interface Exchange {
  /** The key of the later half: where the card is drawn. */
  id: string
  /** In the order they happened. */
  halves: [ExchangeHalf] | [ExchangeHalf, ExchangeHalf]
}

/** A message longer than this (characters or lines) is clipped behind Show more. */
export const RELAY_COLLAPSE_CHARS = 480
export const RELAY_COLLAPSE_LINES = 6

export function relayIsLong(text: string): boolean {
  return text.length > RELAY_COLLAPSE_CHARS || text.split('\n').length > RELAY_COLLAPSE_LINES
}

/**
 * A half pairs with the next half from the opposite direction for the same other
 * chat, unless one from the same direction comes between them. Each is used once.
 * A child reply or error only answers: it comes between, but never opens a pair.
 * A send that was refused never arrived, so it neither pairs nor comes between.
 */
export function pairExchanges(halves: readonly ExchangeHalf[]): Exchange[] {
  const open = new Map<string, ExchangeHalf>()
  const answers = new Map<string, ExchangeHalf>()
  const used = new Set<string>()
  for (const half of halves) {
    if (!half.peerId || (half.direction === 'out' && half.failed)) continue
    const earlier = open.get(half.peerId)
    if (earlier && earlier.direction !== half.direction) {
      answers.set(half.key, earlier)
      used.add(earlier.key)
      open.delete(half.peerId)
    } else if (half.kind === 'reply' || half.kind === 'error') {
      open.delete(half.peerId)
    } else {
      open.set(half.peerId, half)
    }
  }
  return halves.filter((half) => !used.has(half.key)).map((half) => {
    const earlier = answers.get(half.key)
    return { id: half.key, halves: earlier ? [earlier, half] : [half] }
  })
}

/** What a card is keyed by on screen: a delegation keeps it as its call row's result lands. */
export function exchangeKey({ id, halves }: Exchange): string {
  return halves[halves.length - 1].blockId ?? id
}

export function exchangeState({ halves }: Exchange): ExchangeState {
  if (halves.some((half) => half.failed)) return 'failed'
  if (halves.length === 2) return 'replied'
  const [only] = halves
  return only.direction === 'in' ? 'message' : only.settled ?? 'waiting'
}

/* ── Reading the halves ─────────────────────────────────── */

/** A tool by its own name, however the engine prefixes an MCP server to it. */
export function isToolNamed(msg: Pick<Message, 'toolCall'>, name: string): boolean {
  const call = msg.toolCall || ''
  return call === name || call.endsWith(`_${name}`)
}

/** Where a `send_to_session` call went and what it said, read from the tool row's stored input. */
export function dispatchTargetOf(msg: Pick<Message, 'meta'>): { sessionId: string; message?: string; failed: boolean } | null {
  const detail = toolDetailOf(msg)
  const sessionId = text(detail?.input?.sessionId).trim()
  if (!sessionId) return null
  const message = typeof detail?.input?.message === 'string' ? detail.input.message : undefined
  return { sessionId, message, failed: detail?.isError === true }
}

/** The session a `spawn_session` or `delegate_task` call answered with. */
function sessionIdOfResult(output: string | undefined): string | undefined {
  return output?.match(/"sessionId"\s*:\s*"([^"\\]+)"/)?.[1]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

interface Sent {
  /** Targets of the gateway's `dispatch` blocks: their tool calls are the same send. */
  blockTargets: Set<string>
  /** The gateway's delegation block for each child session. */
  delegations: Map<string, ChatBlock>
  /** The last `delegate_task` row for each child session: the one that block speaks of. */
  lastCalls: Map<string, Message>
}

function blocksOfType(messages: Message[], type: ChatBlock['type']): ChatBlock[] {
  return messages.flatMap((message) => message.blocks ?? []).filter((block) => block.type === type)
}

function blockTargetsOf(messages: Message[]): Set<string> {
  return new Set(blocksOfType(messages, 'dispatch').map((block) => text(block.payload.targetSessionId)).filter(Boolean))
}

/** A `delegate_task` call that answered with its session. */
function delegateCallOf(msg: Message) {
  if (!isToolNamed(msg, 'delegate_task')) return null
  const detail = toolDetailOf(msg)
  if (!detail || detail.isError) return null
  const sessionId = sessionIdOfResult(detail.output)
  return sessionId ? { sessionId, input: detail.input ?? {} } : null
}

function sentOf(messages: Message[]): Sent {
  const delegations = new Map(blocksOfType(messages, 'delegation').map((block) => [text(block.payload.childSessionId), block]))
  const lastCalls = new Map<string, Message>()
  for (const message of messages) {
    const call = delegateCallOf(message)
    if (call) lastCalls.set(call.sessionId, message)
  }
  return { blockTargets: blockTargetsOf(messages), delegations, lastCalls }
}

/**
 * Whether a tool row only repeats what one of the gateway's blocks already says.
 * A refused call made no block, and a send whose input is not in yet cannot be
 * told apart from one that has none, so both stay as tool rows.
 */
export function saidByBlock(messages: Message[]): (msg: Message) => boolean {
  const targets = blockTargetsOf(messages)
  const delegated = blocksOfType(messages, 'delegation').length > 0
  return (msg) => {
    if (msg.role !== 'assistant' || !msg.toolCall) return false
    if (isToolNamed(msg, 'delegate_task')) return delegated && !toolDetailOf(msg)?.isError
    if (!isToolNamed(msg, 'send_to_session')) return false
    const target = dispatchTargetOf(msg)
    return target ? !target.failed && targets.has(target.sessionId) : targets.size > 0
  }
}

type HalfBase = Pick<ExchangeHalf, 'key' | 'index' | 'messageId' | 'timestamp'>

function replyHalf(msg: Message, base: HalfBase): ExchangeHalf | null {
  const reply = parseTeammateReply(msg)
  if (!reply) return null
  const failed = reply.kind === 'error'
  return {
    ...base,
    direction: 'in',
    kind: reply.kind,
    peerId: reply.childSessionId,
    peerName: reply.employeeDisplay,
    employee: reply.employee,
    text: reply.fullMessage || reply.preview || (failed ? "Couldn't finish" : ''),
    ...(failed ? { failed } : {}),
  }
}

function relayHalf(msg: Message, base: HalfBase): ExchangeHalf | null {
  const relay = parseAgentRelay(msg)
  if (!relay) return null
  return {
    ...base,
    direction: 'in',
    kind: 'relay',
    peerId: relay.fromSessionId,
    peerName: relay.fromDisplay,
    employee: relay.fromLabel,
    text: relay.text,
    hops: relay.hops,
  }
}

/** A half this chat sent from a tool call, which names no one. */
function calledBy(base: HalfBase, kind: ExchangeKind, rest: Partial<ExchangeHalf>): ExchangeHalf {
  return { ...base, direction: 'out', kind, peerName: '', employee: '', text: '', ...rest }
}

/** A follow-up no `dispatch` block covers. */
function sendHalf(msg: Message, base: HalfBase, sent: Sent): ExchangeHalf | null {
  const target = dispatchTargetOf(msg)
  // A failed call made no block, so it keeps its own half (the sender must see it failed).
  if (!target || (!target.failed && sent.blockTargets.has(target.sessionId))) return null
  return calledBy(base, 'dispatch', { peerId: target.sessionId, text: target.message?.trim() ?? '', ...(target.failed ? { failed: true } : {}) })
}

/** A spawn that answered with its session. One still running, or refused, stays a tool row. */
function spawnHalf(msg: Message, base: HalfBase): ExchangeHalf | null {
  const detail = toolDetailOf(msg)
  if (!detail || detail.isError) return null
  const peerId = sessionIdOfResult(detail.output)
  if (!peerId) return null
  const input = detail.input ?? {}
  return calledBy(base, 'spawn', {
    peerId,
    employee: text(input.employee),
    text: text(input.prompt).trim(),
    ...(input.notifyParent === false ? { settled: 'message' } : {}),
  })
}

/** A delegation, where it was asked. The block is updated in place, so it cannot say where or what. */
function delegateHalf(msg: Message, base: HalfBase, sent: Sent): ExchangeHalf | null {
  const call = delegateCallOf(msg)
  if (!call) return null
  const card = sent.lastCalls.get(call.sessionId) === msg ? sent.delegations.get(call.sessionId) : undefined
  return calledBy(base, 'delegation', {
    peerId: call.sessionId,
    ...namesOf(card, call.input),
    ...settledCall(card, call),
  })
}

function namesOf(card: ChatBlock | undefined, input: Record<string, unknown>) {
  const title = text(input.title) || (card ? headingOf(card) : '')
  return {
    employee: text(card?.payload.employee) || text(input.employee),
    peerName: text(card?.payload.employeeDisplay),
    text: text(input.task).trim() || title,
    ...(title ? { title } : {}),
  }
}

function settledCall(card: ChatBlock | undefined, { sessionId, input }: NonNullable<ReturnType<typeof delegateCallOf>>): Partial<ExchangeHalf> {
  const settled = (card && settledBy(card.status, sessionId)) || (input.notifyParent === false ? 'message' : undefined)
  return { ...(card ? { blockId: card.id } : {}), ...(settled ? { settled } : {}) }
}

function calledHalf(msg: Message, base: HalfBase, sent: Sent): ExchangeHalf | null {
  if (isToolNamed(msg, 'send_to_session')) return sendHalf(msg, base, sent)
  if (isToolNamed(msg, 'delegate_task')) return delegateHalf(msg, base, sent)
  return isToolNamed(msg, 'spawn_session') ? spawnHalf(msg, base) : null
}

/** What both of the gateway's outgoing blocks say about their half. */
function blockBase(block: ChatBlock, base: HalfBase, peer: JsonValue | undefined, at: JsonValue | undefined) {
  const employee = text(block.payload.employee)
  return {
    ...base,
    key: block.id,
    blockId: block.id,
    timestamp: typeof at === 'number' ? at : base.timestamp,
    direction: 'out' as const,
    peerId: text(peer) || undefined,
    peerName: text(block.payload.employeeDisplay) || employee,
    employee,
  }
}

function dispatchHalf(block: ChatBlock, base: HalfBase): ExchangeHalf {
  const { targetSessionId, sentAt, message, preview } = block.payload
  const half = blockBase(block, base, targetSessionId, sentAt)
  // The whole message when the gateway sent it, else the one-line preview an older block carries.
  return { ...half, kind: 'dispatch', text: text(message) || text(preview), ...(half.peerId ? {} : { settled: 'message' }) }
}

function settledBy(status: ChatBlock['status'], peerId: string | undefined): ExchangeHalf['settled'] {
  if (status === 'done' || status === 'completed') return 'replied'
  if (status === 'error') return 'failed'
  return peerId ? undefined : 'message'
}

function headingOf(block: ChatBlock): string {
  return text(block.payload.title) || block.title || 'Delegated task'
}

/** A delegation whose call row is not here to read it from. */
function delegationHalf(block: ChatBlock, base: HalfBase): ExchangeHalf {
  const { childSessionId, dispatchedAt } = block.payload
  const half = blockBase(block, base, childSessionId, dispatchedAt)
  const heading = headingOf(block)
  const settled = settledBy(block.status, half.peerId)
  return { ...half, kind: 'delegation', text: heading, title: heading, ...(settled ? { settled } : {}) }
}

function blockHalf(block: ChatBlock, base: HalfBase, sent: Sent): ExchangeHalf | null {
  if (block.type === 'dispatch') return dispatchHalf(block, base)
  if (block.type !== 'delegation' || sent.lastCalls.has(text(block.payload.childSessionId))) return null
  return delegationHalf(block, base)
}

function rowHalves(msg: Message, base: HalfBase, sent: Sent): (ExchangeHalf | null)[] {
  if (msg.role === 'notification') return [replyHalf(msg, base) ?? relayHalf(msg, base)]
  if (msg.role !== 'assistant') return []
  if (msg.toolCall) return [calledHalf(msg, base, sent)]
  return (msg.blocks ?? []).map((block) => blockHalf(block, base, sent))
}

/** Every half in the transcript, in order. */
export function exchangeHalves(messages: Message[]): ExchangeHalf[] {
  const sent = sentOf(messages)
  return messages.flatMap((msg, index) => {
    const id = msg.id || `idx-${index}`
    return rowHalves(msg, { key: id, index, messageId: id, timestamp: msg.timestamp }, sent)
      .filter((half): half is ExchangeHalf => half !== null)
  })
}
