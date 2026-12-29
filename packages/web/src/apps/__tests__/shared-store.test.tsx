import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createShared, useShared } from '../sdk/shared'
import * as storeModule from '../shared-store'
import { SharedStore, type SharedStoreDeps } from '../shared-store'

/** A socket the test drives by hand: the gateway's frames in, the page's opens and closes out. */
class FakeSocket {
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onopen: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  closed = false
  constructor(readonly path: string) {}
  close() {
    this.closed = true
  }
  send(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
  }
  drop() {
    this.onclose?.({} as CloseEvent)
  }
}

function setup() {
  const sockets: FakeSocket[] = []
  const posts: { path: string; body: unknown }[] = []
  let reply: (body: unknown) => { ok: boolean; status: number; body: unknown } = () => ({ ok: true, status: 200, body: { version: 1 } })
  const timers: (() => void)[] = []
  const deps: SharedStoreDeps = {
    openSocket: (path) => {
      const socket = new FakeSocket(path)
      sockets.push(socket)
      return socket
    },
    post: async (path, body) => {
      posts.push({ path, body })
      const answer = reply(body)
      return { ok: answer.ok, status: answer.status, json: async () => answer.body }
    },
    schedule: (run) => {
      timers.push(run)
      return () => undefined
    },
  }
  const store = new SharedStore('meal-prep', deps)
  const snapshot = (socket: FakeSocket, version: number, data: Record<string, unknown>) => socket.send({ type: 'snapshot', version, data })
  return { store, sockets, posts, timers, snapshot, replyWith: (fn: typeof reply) => (reply = fn) }
}

const item = (id: string, over: Record<string, unknown> = {}) => ({ id, updatedAt: 1, title: id, ...over })

describe('SharedStore', () => {
  it('opens the app\'s socket on first use and closes it when the last view lets go', () => {
    const { store, sockets } = setup()
    const a = store.acquire()
    const b = store.acquire()
    expect(sockets).toHaveLength(1)
    expect(sockets[0]!.path).toBe('/api/apps/meal-prep/shared')
    a()
    expect(sockets[0]!.closed).toBe(false)
    b()
    b()
    expect(sockets[0]!.closed).toBe(true)
  })

  it('takes the snapshot, then applies each change in order', () => {
    const { store, sockets, snapshot } = setup()
    store.acquire()
    const socket = sockets[0]!
    snapshot(socket, 4, { steps: { kind: 'list', value: [item('a')] }, freezer: { kind: 'map', value: {} }, oven: { kind: 'value', value: false } })
    expect(store.ready()).toBe(true)

    socket.send({ key: 'steps', op: 'push', item: item('b'), index: 1, version: 5 })
    socket.send({ key: 'steps', op: 'update', id: 'a', patch: { title: 'A2' }, updatedAt: 9, version: 6 })
    socket.send({ key: 'steps', op: 'move', id: 'b', toIndex: 0, version: 7 })
    socket.send({ key: 'freezer', op: 'mapSet', mapKey: 'stew', value: { portions: 2 }, version: 8 })
    socket.send({ key: 'oven', op: 'set', value: true, version: 9 })
    socket.send({ key: 'steps', op: 'remove', id: 'a', version: 10 })

    const data = store.snapshot()
    expect((data.steps!.value as { id: string }[]).map((entry) => entry.id)).toEqual(['b'])
    expect(data.freezer!.value).toEqual({ stew: { portions: 2 } })
    expect(data.oven!.value).toBe(true)

    socket.send({ key: 'freezer', op: 'mapDelete', mapKey: 'stew', version: 11 })
    socket.send({ key: 'steps', op: 'clear', version: 12 })
    expect(store.snapshot().freezer!.value).toEqual({})
    expect(store.snapshot().steps!.value).toEqual([])
  })

  it('patches only the fields given, so two writers of different fields both win', () => {
    const { store, sockets, snapshot } = setup()
    store.acquire()
    snapshot(sockets[0]!, 1, { steps: { kind: 'list', value: [item('a', { status: 'waiting', minutes: 5 })] } })
    sockets[0]!.send({ key: 'steps', op: 'update', id: 'a', patch: { status: 'running' }, updatedAt: 2, version: 2 })
    sockets[0]!.send({ key: 'steps', op: 'update', id: 'a', patch: { minutes: 9 }, updatedAt: 3, version: 3 })
    expect(store.snapshot().steps!.value).toEqual([{ id: 'a', updatedAt: 3, title: 'a', status: 'running', minutes: 9 }])
  })

  it('ignores a change it already has and a change before any snapshot', () => {
    const { store, sockets, snapshot } = setup()
    store.acquire()
    const socket = sockets[0]!
    socket.send({ key: 'oven', op: 'set', value: true, version: 1 })
    expect(store.snapshot()).toEqual({})
    snapshot(socket, 3, { oven: { kind: 'value', value: false } })
    socket.send({ key: 'oven', op: 'set', value: true, version: 3 })
    expect(store.snapshot().oven!.value).toBe(false)
  })

  it('asks for a fresh snapshot when a change skips a version', () => {
    const { store, sockets, snapshot } = setup()
    store.acquire()
    snapshot(sockets[0]!, 1, { oven: { kind: 'value', value: false } })
    sockets[0]!.send({ key: 'oven', op: 'set', value: true, version: 3 })
    expect(sockets[0]!.closed).toBe(true)
    expect(sockets).toHaveLength(2)
    snapshot(sockets[1]!, 3, { oven: { kind: 'value', value: true } })
    expect(store.snapshot().oven!.value).toBe(true)
  })

  it('reopens after the socket drops while a view is open, and not after the last one is gone', () => {
    const { store, sockets, timers } = setup()
    const release = store.acquire()
    sockets[0]!.drop()
    expect(timers).toHaveLength(1)
    timers.shift()!()
    expect(sockets).toHaveLength(2)
    release()
    sockets[1]!.drop()
    expect(timers).toHaveLength(0)
  })

  it('keeps its data after the last view lets go, for the next one to start from', () => {
    const { store, sockets, snapshot } = setup()
    const release = store.acquire()
    snapshot(sockets[0]!, 1, { oven: { kind: 'value', value: true } })
    release()
    expect(store.snapshot().oven!.value).toBe(true)
  })

  it('posts one operation to the key\'s address and settles with the item the gateway made', async () => {
    const { store, sockets, posts, snapshot, replyWith } = setup()
    store.acquire()
    snapshot(sockets[0]!, 2, {})
    replyWith(() => ({ ok: true, status: 200, body: { version: 2, item: item('xyz12345') } }))
    const result = await store.write('steps', { op: 'push', item: { title: 'x' } })
    expect(posts).toEqual([{ path: '/api/apps/meal-prep/shared/steps', body: { op: 'push', item: { title: 'x' } } }])
    expect(result.item?.id).toBe('xyz12345')
  })

  /** Starts a write the gateway answers with `version`, and says whether it has settled. */
  async function writing(ctx: ReturnType<typeof setup>, version: number) {
    ctx.replyWith(() => ({ ok: true, status: 200, body: { version } }))
    const state = { settled: false, done: Promise.resolve() as Promise<unknown> }
    state.done = ctx.store.write('oven', { op: 'set', value: true }).then(() => (state.settled = true))
    await new Promise((resolve) => setTimeout(resolve, 0))
    return state
  }

  it('settles a write once the copy has it, so a read straight after is the new value', async () => {
    const ctx = setup()
    ctx.store.acquire()
    ctx.snapshot(ctx.sockets[0]!, 1, { oven: { kind: 'value', value: false } })
    const write = await writing(ctx, 2)
    expect(write.settled).toBe(false)
    ctx.sockets[0]!.send({ key: 'oven', op: 'set', value: true, version: 2 })
    await write.done
    expect(ctx.store.snapshot().oven!.value).toBe(true)
  })

  it('opens the socket for a write made with no view open, and lets it go after', async () => {
    const ctx = setup()
    const write = await writing(ctx, 5)
    expect(ctx.sockets).toHaveLength(1)
    ctx.snapshot(ctx.sockets[0]!, 5, { oven: { kind: 'value', value: true } })
    await write.done
    expect(ctx.store.snapshot().oven!.value).toBe(true)
    expect(ctx.sockets[0]!.closed).toBe(true)
  })

  it('does not hold a write the gateway applied when the socket never delivers it', async () => {
    const ctx = setup()
    const write = await writing(ctx, 1)
    expect(write.settled).toBe(false)
    ctx.timers.shift()!()
    await write.done
    expect(write.settled).toBe(true)
  })

  // Deleting an app's data closes its sockets and starts the version again, so a number kept from before says nothing.
  it.each([
    ['the last view let go', (_socket: FakeSocket, release: () => void) => release()],
    ['the gateway closed the socket', (socket: FakeSocket) => socket.drop()],
  ])('waits for a fresh snapshot after %s, even where the count has started again', async (_name, lose) => {
    const { store, sockets, snapshot, timers } = setup()
    const release = store.acquire()
    snapshot(sockets[0]!, 9, { count: { kind: 'value', value: 3 } })
    lose(sockets[0]!, release)

    const settled = vi.fn()
    void store.write('count', { op: 'set', value: 1 }).then(settled)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).not.toHaveBeenCalled()

    // A socket is open for the write, or the reconnect opens one.
    if (sockets.length === 1) timers.shift()?.()
    snapshot(sockets.at(-1)!, 1, { count: { kind: 'value', value: 1 } })
    await vi.waitFor(() => expect(settled).toHaveBeenCalled())
    expect(store.snapshot().count?.value).toBe(1)
  })

  it('rejects a write the gateway refused, with its words', async () => {
    const { store, replyWith } = setup()
    replyWith(() => ({ ok: false, status: 413, body: { error: { message: 'steps is past the 256 KB cap' } } }))
    await expect(store.write('freezer', { op: 'clear' })).rejects.toThrow('256 KB cap')
    replyWith(() => ({ ok: false, status: 409, body: { error: 'steps is a list' } }))
    await expect(store.write('steps', { op: 'set', value: 1 })).rejects.toThrow('steps is a list')
  })
})

describe('shared handles and useShared', () => {
  function bound() {
    const ctx = setup()
    vi.spyOn(storeModule, 'sharedStoreFor').mockReturnValue(ctx.store)
    return { ...ctx, shared: createShared('meal-prep') }
  }

  it('reads the initial value until the snapshot has the key, and the live copy after', () => {
    const { shared, store, sockets, snapshot } = bound()
    const oven = shared.value('oven', false)
    const steps = shared.list<{ title: string }>('steps')
    const freezer = shared.map<{ portions: number }>('freezer')
    expect(oven.get()).toBe(false)
    expect(steps.all()).toEqual([])
    expect(freezer.entries()).toEqual([])

    store.acquire()
    snapshot(sockets[0]!, 1, { oven: { kind: 'value', value: true }, steps: { kind: 'list', value: [item('a')] }, freezer: { kind: 'map', value: { stew: { portions: 3 } } } })
    expect(oven.get()).toBe(true)
    expect(steps.get('a')?.title).toBe('a')
    expect(steps.get('nope')).toBeUndefined()
    expect(freezer.get('stew')).toEqual({ portions: 3 })
    expect(freezer.get('constructor')).toBeUndefined()
    expect(freezer.entries()).toEqual([['stew', { portions: 3 }]])
  })

  it('reads a value never written as its own initial value, whatever older code gave the snapshot, until it is written', () => {
    const { shared, store, sockets, snapshot } = bound()
    store.acquire()
    snapshot(sockets[0]!, 0, { session: { kind: 'value', value: { a: 1 }, unset: true } })
    const session = shared.value<object | null>('session', { a: 1, meals: [] })
    expect(session.get()).toEqual({ a: 1, meals: [] })
    expect(session.get()).toBe(session.get())
    sockets[0]!.send({ key: 'session', op: 'set', value: null, version: 1 })
    expect(session.get()).toBeNull()
  })

  it('re-renders a component when any writer changes the data, and not otherwise', () => {
    const { shared, store, sockets, snapshot } = bound()
    const steps = shared.list<{ title: string }>('steps')
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useShared(steps) as unknown[]
    })
    expect(sockets).toHaveLength(1)
    act(() => snapshot(sockets[0]!, 1, { steps: { kind: 'list', value: [item('a')] }, other: { kind: 'value', value: 1 } }))
    expect(result.current).toHaveLength(1)
    const before = renders
    act(() => sockets[0]!.send({ key: 'steps', op: 'push', item: item('b'), index: 1, version: 2 }))
    expect(result.current).toHaveLength(2)
    expect(renders).toBe(before + 1)
    // The same array between changes: a read in render does not loop.
    expect(useSharedSnapshot(steps)).toBe(useSharedSnapshot(steps))
    expect(store.ready()).toBe(true)
  })

  it('sends writes as operations and settles with their result', async () => {
    const { shared, store, sockets, posts, snapshot, replyWith } = bound()
    store.acquire()
    snapshot(sockets[0]!, 1, {})
    replyWith((body) => ({ ok: true, status: 200, body: { version: 1, item: (body as { op: string }).op === 'push' ? item('new00001') : undefined } }))
    const steps = shared.list<{ title: string }>('steps')
    expect((await steps.push({ title: 'x' })).id).toBe('new00001')
    await steps.update('a', { title: 'y' })
    await steps.remove('a')
    await steps.move('a', 2)
    await steps.clear()
    const freezer = shared.map<number>('freezer')
    await freezer.set('k', 1)
    await freezer.delete('k')
    expect(await shared.value('oven', false).set(true)).toBe(true)
    expect(posts.map((post) => (post.body as { op: string }).op)).toEqual(['push', 'update', 'remove', 'move', 'clear', 'mapSet', 'mapDelete', 'set'])
  })

  it('refuses a key the gateway would, and a value that is not a handle', () => {
    const { shared } = bound()
    expect(() => shared.list('has space')).toThrow(/shared key/)
    expect(() => shared.value('x'.repeat(65), 0)).toThrow(/shared key/)
    expect(() => shared.map('')).toThrow(/shared key/)
    expect(() => renderHook(() => useShared({}))).toThrow(/handle/)
  })
})

function useSharedSnapshot(handle: unknown): unknown {
  const { result } = renderHook(() => useShared(handle))
  return result.current
}
