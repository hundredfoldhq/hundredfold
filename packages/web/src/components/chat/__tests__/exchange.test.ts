import { describe, expect, it } from 'vitest'
import { groupMessages } from '../chat-messages'
import { exchangeHalves, exchangeState, pairExchanges, type Exchange } from '../exchange'
import type { Message } from '@/lib/conversations'
import type { ChatBlock } from '@/lib/blocks'

const T0 = 1_780_000_000_000
let clock = T0

function row(id: string, over: Partial<Message>): Message {
  clock += 1_000
  return { id, role: 'assistant', content: '', timestamp: clock, ...over }
}

const send = (id: string, sessionId: string, extra: Record<string, unknown> = {}) => row(id, {
  content: 'Used send_to_session',
  toolCall: 'mcp__hundredfold__send_to_session',
  meta: { tool: { input: { sessionId, message: `${id} text` }, ...extra } },
})

const relay = (id: string, fromSessionId: string | undefined) => row(id, {
  role: 'notification',
  content: `📨 From dev: ${id}`,
  ...(fromSessionId ? { meta: { kind: 'agent-relay', fromSessionId, fromLabel: 'dev', hops: 1, maxHops: 12, fullMessage: `${id} text` } } : {}),
})

const child = (id: string, childSessionId: string, kind: 'child-reply' | 'child-error' = 'child-reply') => row(id, {
  role: 'notification',
  content: kind === 'child-reply' ? '📩 Dev replied\nok' : "⚠️ Dev couldn't finish\nno",
  meta: { kind, employee: 'dev', employeeDisplay: 'Dev', childSessionId, fullMessage: `${id} text` },
})

const delegation = (id: string, childSessionId: string, status: ChatBlock['status'] = 'running') => row(id, {
  content: 'Fix it',
  blocks: [{ id: `dg-${id}`, type: 'delegation', version: 1, status, payload: { employee: 'dev', employeeDisplay: 'Dev', title: 'Fix it', childSessionId, dispatchedAt: T0 } }],
})

const exchanges = (messages: Message[]): Exchange[] => pairExchanges(exchangeHalves(messages))
const shape = (messages: Message[]) => exchanges(messages).map((exchange) => [exchange.halves.map((half) => half.messageId).join('+'), exchangeState(exchange)])

describe('pairing', () => {
  it('pairs what this chat asked with the reply, by send or by delegation', () => {
    expect(shape([send('q', 'a'), relay('r', 'a')])).toEqual([['q+r', 'replied']])
    expect(shape([delegation('d', 'a'), child('r', 'a')])).toEqual([['d+r', 'replied']])
  })

  it('pairs what another chat asked with this chat\'s answer', () => {
    expect(shape([relay('q', 'a'), send('r', 'a')])).toEqual([['q+r', 'replied']])
  })

  it('leaves an unanswered send waiting and an unanswered message as a message', () => {
    expect(shape([send('q', 'a')])).toEqual([['q', 'waiting']])
    expect(shape([relay('m', 'a')])).toEqual([['m', 'message']])
    expect(shape([child('m', 'a')])).toEqual([['m', 'message']])
  })

  it('gives the reply to the later of two requests in a row', () => {
    expect(shape([send('q1', 'a'), send('q2', 'a'), relay('r', 'a')])).toEqual([['q1', 'waiting'], ['q2+r', 'replied']])
    expect(shape([relay('m1', 'a'), relay('m2', 'a'), send('r', 'a')])).toEqual([['m1', 'message'], ['m2+r', 'replied']])
  })

  it('uses each half once', () => {
    expect(shape([send('q', 'a'), relay('r', 'a'), relay('r2', 'a')])).toEqual([['q+r', 'replied'], ['r2', 'message']])
  })

  it('pairs interleaved chats each with their own, at the later half', () => {
    expect(shape([send('qa', 'a'), send('qb', 'b'), relay('rb', 'b'), relay('ra', 'a')])).toEqual([['qb+rb', 'replied'], ['qa+ra', 'replied']])
  })

  it('never lets a child reply or error stand as the request a later send answers', () => {
    expect(shape([delegation('d', 'a'), child('r', 'a'), send('q', 'a')])).toEqual([['d+r', 'replied'], ['q', 'waiting']])
    // The report answered the delegation, so the callback after it answers nothing and asks nothing.
    expect(shape([delegation('d', 'a'), relay('report', 'a'), child('r', 'a'), send('q', 'a')]))
      .toEqual([['d+report', 'replied'], ['r', 'message'], ['q', 'waiting']])
    expect(shape([child('e', 'a', 'child-error'), send('q', 'a')])).toEqual([['e', 'failed'], ['q', 'waiting']])
    // It still comes between: the earlier message is no longer the one being answered.
    expect(shape([relay('m', 'a'), child('r', 'a'), send('q', 'a')])).toEqual([['m', 'message'], ['r', 'message'], ['q', 'waiting']])
  })

  it('marks a refused send failed and keeps it out of the pairing', () => {
    expect(shape([send('x', 'a', { isError: true })])).toEqual([['x', 'failed']])
    // The earlier request still gets the reply: the refused one never arrived.
    expect(shape([send('q', 'a'), send('x', 'a', { isError: true }), relay('r', 'a')])).toEqual([['x', 'failed'], ['q+r', 'replied']])
  })

  it('marks a child error failed, alone or answering a delegation', () => {
    expect(shape([child('e', 'a', 'child-error')])).toEqual([['e', 'failed']])
    expect(shape([delegation('d', 'a', 'error'), child('e', 'a', 'child-error')])).toEqual([['d+e', 'failed']])
  })

  it('never pairs a legacy relay that names no session', () => {
    expect(shape([relay('m1', undefined), relay('m2', undefined)])).toEqual([['m1', 'message'], ['m2', 'message']])
  })

  it('reads an unanswered delegation\'s own state from its block', () => {
    expect(shape([delegation('d', 'a', 'done')])).toEqual([['d', 'replied']])
    expect(shape([delegation('d', 'a', 'error')])).toEqual([['d', 'failed']])
    expect(shape([delegation('d', 'a', 'waiting')])).toEqual([['d', 'waiting']])
  })
})

describe('reading the halves', () => {
  const spawn = (id: string, input: Record<string, unknown>, output: string | undefined) => row(id, {
    content: 'Used spawn_session',
    toolCall: 'mcp__hundredfold__spawn_session',
    meta: { tool: { input, ...(output ? { output } : {}) } },
  })

  const delegate = (id: string, task: string, over: Record<string, unknown> = {}) => row(id, {
    content: 'Used delegate_task',
    toolCall: 'mcp__hundredfold__delegate_task',
    meta: { tool: { input: { task, employee: 'dev' }, output: '{"workItemId":"w","sessionId":"a"}', ...over } },
  })
  // The gateway keeps one block per Todo and rewrites it where it first stood.
  const redelegated = () => [delegate('c1', 'First job'), delegation('d', 'a'), child('r1', 'a'), delegate('c2', 'Second job')]

  it('pairs a spawn with its child\'s reply, by the session its result names', () => {
    const messages = [spawn('s', { prompt: 'Review it', employee: 'qa' }, '{\n  "sessionId": "kid",\n  "status": "running"\n}'), child('r', 'kid')]
    expect(shape(messages)).toEqual([['s+r', 'replied']])
    expect(exchangeHalves(messages)[0]).toMatchObject({ kind: 'spawn', peerId: 'kid', text: 'Review it', employee: 'qa' })
  })

  it('does not wait on a spawn that asked for no updates, and skips one with no session yet', () => {
    expect(shape([spawn('s', { prompt: 'x', notifyParent: false }, '{"sessionId":"kid"}')])).toEqual([['s', 'message']])
    expect(exchangeHalves([spawn('s', { prompt: 'x' }, undefined)])).toEqual([])
  })

  it('reads an opencode tool name as the same send', () => {
    const call = row('q', { toolCall: 'hundredfold_send_to_session', content: 'Used', meta: { tool: { input: { sessionId: 'a', message: 'hi' } } } })
    expect(exchangeHalves([call])).toHaveLength(1)
  })

  it('takes a delegation\'s text from its brief, and its one line from its title', () => {
    const call = delegate('c', 'The whole brief.')
    expect(exchangeHalves([call, delegation('d', 'a')])).toMatchObject([{ kind: 'delegation', text: 'The whole brief.', title: 'Fix it' }])
    expect(exchangeHalves([delegation('d', 'a')])).toMatchObject([{ key: 'dg-d', text: 'Fix it' }])
  })

  it('asks again where a second delegation was sent, not on the block it rewrote', () => {
    expect(shape(redelegated())).toEqual([['c1+r1', 'replied'], ['c2', 'waiting']])
    expect(shape([...redelegated(), child('r2', 'a')])).toEqual([['c1+r1', 'replied'], ['c2+r2', 'replied']])
    expect(exchangeHalves(redelegated()).map((half) => [half.messageId, half.text])).toEqual([['c1', 'First job'], ['r1', 'r1 text'], ['c2', 'Second job']])
  })

  it('lets the block speak for the latest delegation only', () => {
    const messages = [delegate('c1', 'First job'), delegation('d', 'a', 'done'), delegate('c2', 'Second job')]
    expect(shape(messages)).toEqual([['c1', 'waiting'], ['c2', 'replied']])
    expect(exchangeHalves(messages)[1]).toMatchObject({ title: 'Fix it', blockId: 'dg-d' })
  })

  it('keeps a call its block does not cover as a tool row', () => {
    const rows = (messages: Message[]) => groupMessages(messages).flatMap((item) => item.kind === 'tool-group' ? item.msgs.map((msg) => msg.id) : [])
    // Refused: no block was made for it.
    expect(rows([delegation('d', 'b'), delegate('refused', 'x', { output: 'delegation refused (403)', isError: true })])).toEqual(['refused'])
    // No input yet: nothing says where the send is going.
    expect(rows([row('early', { toolCall: 'send_to_session', content: 'Using send_to_session' })])).toEqual(['early'])
    expect(exchangeHalves([row('early', { toolCall: 'send_to_session', content: 'Using send_to_session' })])).toEqual([])
  })

  it('counts a send once when the gateway also drew it as a block', () => {
    const block = row('b', { content: 'Followed up', blocks: [{ id: 'dp', type: 'dispatch', version: 1, payload: { targetSessionId: 'a', employee: 'dev', employeeDisplay: 'Dev', preview: 'hi', sentAt: T0 } }] })
    expect(shape([send('q', 'a'), block])).toEqual([['b', 'waiting']])
  })
})
