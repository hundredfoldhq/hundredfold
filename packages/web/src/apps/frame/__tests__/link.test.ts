import { describe, expect, it } from 'vitest'
import { sharedStoreFor, installSharedStoreDeps, clearSharedStores } from '../../shared-store'
import type { FromFrame } from '../protocol'
import { createLink } from '../runtime/link'

function linked() {
  const posted: FromFrame[] = []
  const link = createLink({ postMessage: (message: FromFrame) => void posted.push(message) })
  return { link, posted }
}

describe('the frame’s end of the link', () => {
  it('carries a server function call, and answers it as fetch would', async () => {
    const { link, posted } = linked()
    const answer = link.fetchFor('meal-prep')('/api/apps/meal-prep/call/add%24', { method: 'POST', body: '{"a":1}' })
    expect(posted).toEqual([{ type: 'call', fn: 'add$', body: '{"a":1}', id: 1 }])
    link.reply({ type: 'reply', id: 1, value: { status: 409, body: '{"error":{"code":"conflict"}}' } })
    const response = await answer
    expect(response.ok).toBe(false)
    await expect(response.json()).resolves.toEqual({ error: { code: 'conflict' } })
  })

  it.each([
    ['/api/apps/other/call/x', { method: 'POST', body: '{}' }],
    ['/api/sessions', { method: 'POST', body: '{}' }],
    ['https://example.com/', undefined],
    ['/api/apps/meal-prep/call/x', undefined],
  ])('refuses to fetch %s', async (url, init) => {
    const { link, posted } = linked()
    await expect(link.fetchFor('meal-prep')(url, init)).rejects.toThrow(TypeError)
    expect(posted).toEqual([])
  })

  it('feeds the shared store from the dashboard’s socket', async () => {
    const { link, posted } = linked()
    clearSharedStores()
    installSharedStoreDeps(link.shared)
    const store = sharedStoreFor('meal-prep')
    const release = store.acquire()
    expect(posted).toEqual([{ type: 'socket', socket: 1, action: 'open' }])
    link.socketEvent({ type: 'socket', socket: 1, event: 'message', data: JSON.stringify({ type: 'snapshot', version: 1, data: { n: { kind: 'value', value: 4 } } }) })
    expect(store.snapshot().n?.value).toBe(4)
    const write = store.write('n', { op: 'set', value: 5 })
    await Promise.resolve()
    expect(posted[1]).toEqual({ type: 'write', key: 'n', op: { op: 'set', value: 5 }, id: 1 })
    link.socketEvent({ type: 'socket', socket: 1, event: 'message', data: JSON.stringify({ key: 'n', op: 'set', value: 5, version: 2 }) })
    link.reply({ type: 'reply', id: 1, value: { status: 200, body: '{"version":2}' } })
    await write
    release()
    expect(posted.at(-1)).toEqual({ type: 'socket', socket: 1, action: 'close' })
    installSharedStoreDeps(null)
    clearSharedStores()
  })

  it('rejects with the dashboard’s reason', async () => {
    const { link } = linked()
    const asked = link.request({ type: 'verb', verb: 'cron.runs', args: ['..'] })
    link.reply({ type: 'reply', id: 1, error: { name: 'Error', message: 'not allowed: ".." is not a name' } })
    await expect(asked).rejects.toThrow('not allowed')
  })
})
