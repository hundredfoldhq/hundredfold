import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent, GatewayEventListener } from '@hundredfold/gateway-events'
import type { ScheduledMessageWire } from '@/lib/api'
import { orderScheduled, useReloadOnDelivery, useScheduledMessages } from '../use-scheduled-messages'
import { restoreDraft } from '../use-chat-draft'

vi.mock('../use-chat-draft', () => ({ restoreDraft: vi.fn() }))

const list = vi.fn()
const update = vi.fn()
const del = vi.fn()
const sendNow = vi.fn()

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      listScheduledMessages: (...a: unknown[]) => list(...a),
      updateScheduledMessage: (...a: unknown[]) => update(...a),
      deleteScheduledMessage: (...a: unknown[]) => del(...a),
      sendScheduledMessageNow: (...a: unknown[]) => sendNow(...a),
    },
  }
})

function msg(id: string, over: Partial<ScheduledMessageWire> = {}): ScheduledMessageWire {
  return { id, sessionId: 's1', message: id, attachments: [], sendAt: '2026-12-10T09:00:00.000Z', status: 'pending', from: { kind: 'operator' }, createdAt: '2026-12-09T08:00:00.000Z', updatedAt: '2026-12-09T08:00:00.000Z', ...over }
}

function bus() {
  const listeners = new Set<GatewayEventListener>()
  return {
    subscribe: (fn: GatewayEventListener) => { listeners.add(fn); return () => { listeners.delete(fn) } },
    emit: (frame: GatewayEvent) => listeners.forEach((fn) => fn(frame)),
  }
}

beforeEach(() => vi.clearAllMocks())

describe('orderScheduled', () => {
  it('puts the soonest pending first, then failed rows newest first', () => {
    const rows = [
      msg('late', { sendAt: '2026-12-12T09:00:00.000Z' }),
      msg('bad-old', { status: 'failed', updatedAt: '2026-12-01T00:00:00.000Z' }),
      msg('soon', { sendAt: '2026-12-10T09:00:00.000Z' }),
      msg('bad-new', { status: 'failed', updatedAt: '2026-12-08T00:00:00.000Z' }),
    ]
    expect(orderScheduled(rows).map((r) => r.id)).toEqual(['soon', 'late', 'bad-new', 'bad-old'])
  })
})

describe('useScheduledMessages', () => {
  it('reads the session on mount and re-reads on its own scheduled-messages:updated only', async () => {
    const { subscribe, emit } = bus()
    list.mockResolvedValue({ scheduledMessages: [msg('a')] })
    const { result } = renderHook(() => useScheduledMessages('s1', subscribe))
    await waitFor(() => expect(result.current.items.map((r) => r.id)).toEqual(['a']))
    expect(result.current.pendingCount).toBe(1)
    expect(list).toHaveBeenCalledTimes(1)

    list.mockResolvedValue({ scheduledMessages: [] })
    act(() => emit({ event: 'scheduled-messages:updated', payload: { sessionId: 'other' } }))
    expect(list).toHaveBeenCalledTimes(1)
    act(() => emit({ event: 'scheduled-messages:updated', payload: { sessionId: 's1' } }))
    await waitFor(() => expect(result.current.items).toEqual([]))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('has nothing and asks for nothing without a session', () => {
    const { subscribe } = bus()
    const { result } = renderHook(() => useScheduledMessages(null, subscribe))
    expect(result.current.items).toEqual([])
    expect(list).not.toHaveBeenCalled()
  })

  it('verbs call the route, re-read either way, and reject with the failure', async () => {
    const { subscribe } = bus()
    list.mockResolvedValue({ scheduledMessages: [msg('a')] })
    const { result } = renderHook(() => useScheduledMessages('s1', subscribe))
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    update.mockResolvedValue({}); del.mockRejectedValue(new Error('nope')); sendNow.mockResolvedValue({})
    await act(async () => { await result.current.edit('a', { message: 'x' }) })
    expect(update).toHaveBeenCalledWith('a', { message: 'x' })
    await act(async () => { await result.current.sendNow('a') })
    expect(sendNow).toHaveBeenCalledWith('a')
    await act(async () => { await expect(result.current.remove('a')).rejects.toThrow('nope') })
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(4)
  })

  it('keeps what it had when a re-read fails', async () => {
    const { subscribe, emit } = bus()
    list.mockResolvedValueOnce({ scheduledMessages: [msg('a')] })
    const { result } = renderHook(() => useScheduledMessages('s1', subscribe))
    await waitFor(() => expect(result.current.items).toHaveLength(1))
    list.mockRejectedValue(new Error('offline'))
    act(() => emit({ event: 'scheduled-messages:updated', payload: { sessionId: 's1' } }))
    await new Promise((r) => setTimeout(r, 20))
    expect(result.current.items).toHaveLength(1)
  })
})

describe('useScheduledMessages, across chats and edits', () => {
  it("ignores a list that answers for a chat the pane has since left", async () => {
    const { subscribe } = bus()
    let answerA!: (value: unknown) => void
    list.mockImplementation((sessionId: string) => sessionId === 'a'
      ? new Promise((resolve) => { answerA = resolve })
      : Promise.resolve({ scheduledMessages: [msg('from-b', { sessionId: 'b' })] }))
    const { result, rerender } = renderHook(({ id }) => useScheduledMessages(id, subscribe), { initialProps: { id: 'a' } })
    rerender({ id: 'b' })
    await waitFor(() => expect(result.current.items.map((r) => r.id)).toEqual(['from-b']))
    await act(async () => { answerA({ scheduledMessages: [msg('from-a', { sessionId: 'a' })] }) })
    expect(result.current.items.map((r) => r.id)).toEqual(['from-b'])
  })

  const withOpenEdit = async (original = 'first draft') => {
    const bus1 = bus()
    list.mockResolvedValue({ scheduledMessages: [msg('a', { message: original })] })
    const hook = renderHook(() => useScheduledMessages('s1', bus1.subscribe))
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1))
    return { ...hook, ...bus1 }
  }
  const reread = async (emit: (frame: GatewayEvent) => void, rows: ScheduledMessageWire[]) => {
    list.mockResolvedValue({ scheduledMessages: rows })
    await act(async () => { emit({ event: 'scheduled-messages:updated', payload: { sessionId: 's1' } }) })
  }

  it('hands an edited text back to the draft once when its row fires while the edit is open', async () => {
    const { result, emit } = await withOpenEdit()
    act(() => result.current.trackEdit('a', { text: 'edited text', original: 'first draft' }))
    await reread(emit, [])
    expect(restoreDraft).toHaveBeenCalledTimes(1)
    expect(restoreDraft).toHaveBeenCalledWith('s1', 'edited text')
    await reread(emit, [])
    expect(restoreDraft).toHaveBeenCalledTimes(1)
  })

  it('does so too when the row is mid-send or failed, and not for an edit that changed nothing', async () => {
    const first = await withOpenEdit()
    act(() => first.result.current.trackEdit('a', { text: 'edited', original: 'first draft' }))
    await reread(first.emit, [msg('a', { status: 'sending' })])
    expect(restoreDraft).toHaveBeenCalledWith('s1', 'edited')
    vi.mocked(restoreDraft).mockClear()
    first.unmount()
    const second = await withOpenEdit('same')
    act(() => second.result.current.trackEdit('a', { text: 'same', original: 'same' }))
    await reread(second.emit, [])
    expect(restoreDraft).not.toHaveBeenCalled()
  })

  it('keeps nothing back for an edit that was saved or discarded', async () => {
    const { result, emit } = await withOpenEdit()
    act(() => result.current.trackEdit('a', { text: 'edited', original: 'first draft' }))
    act(() => result.current.trackEdit('a', null))
    await reread(emit, [])
    expect(restoreDraft).not.toHaveBeenCalled()
  })
})

describe('useReloadOnDelivery', () => {
  const run = (initial: ScheduledMessageWire[]) => {
    const reload = vi.fn()
    const hook = renderHook(({ items }) => useReloadOnDelivery(items, 's1', reload), { initialProps: { items: initial } })
    return { reload, rerender: (items: ScheduledMessageWire[]) => hook.rerender({ items }) }
  }

  it('re-reads the transcript when a pending row leaves the list', () => {
    const { reload, rerender } = run([msg('a'), msg('b')])
    expect(reload).not.toHaveBeenCalled()
    rerender([msg('b')])
    expect(reload).toHaveBeenCalledTimes(1)
    rerender([msg('b')])
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not when a row only fails, is edited, or a new one arrives', () => {
    const { reload, rerender } = run([msg('a')])
    rerender([msg('a', { status: 'failed' })])
    rerender([msg('a', { status: 'failed' }), msg('c')])
    rerender([msg('a', { status: 'failed' }), msg('c', { message: 'edited' })])
    expect(reload).not.toHaveBeenCalled()
  })

  it('does when a row that was sending goes', () => {
    const { reload, rerender } = run([msg('a', { status: 'sending' })])
    rerender([])
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
