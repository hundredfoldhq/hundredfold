import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_STORAGE_PREFIX, openAppStorage, resetAppStorage } from '../app-storage'
import { MAX_APP_STORAGE, type FrameStorage, type StorageChange } from '../protocol'
import { giveStorage } from '../runtime/storage'

const EMPTY: FrameStorage = { local: [], session: [] }

/** A window as a sandboxed frame has it: every touch of its storage throws. */
function sandboxed() {
  const refuse = () => {
    throw new DOMException('The operation is insecure.', 'SecurityError')
  }
  const target = { document: {} } as unknown as Window
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(target, name, { get: refuse, configurable: true })
  Object.defineProperty(target.document, 'cookie', { get: refuse, set: refuse, configurable: true })
  return target
}

function frame(stored: FrameStorage = EMPTY) {
  const target = sandboxed()
  const sent: StorageChange[] = []
  const receive = giveStorage(target, stored, (change) => sent.push(change))
  return { target, sent, receive }
}

describe('the storage an app is given in its frame', () => {
  it('can be read where the frame’s own throws, cookies included', () => {
    expect(() => sandboxed().localStorage).toThrow('The operation is insecure.')
    const { target } = frame({ local: [['count', '2']], session: [['tab', 'a']] })
    expect(target.localStorage.getItem('count')).toBe('2')
    expect(target.sessionStorage.getItem('tab')).toBe('a')
    expect(target.localStorage.getItem('tab')).toBeNull()
    target.document.cookie = 'a=b'
    expect(target.document.cookie).toBe('')
  })

  it('reads back a write at once, as text, and sends it on', () => {
    const { target, sent } = frame()
    target.localStorage.setItem('count', 1 as unknown as string)
    expect(target.localStorage.getItem('count')).toBe('1')
    target.localStorage.setItem('count', '1')
    target.localStorage.removeItem('missing')
    target.localStorage.removeItem('count')
    target.sessionStorage.setItem('a', 'b')
    target.sessionStorage.clear()
    target.sessionStorage.clear()
    expect(sent).toEqual([
      { area: 'local', key: 'count', value: '1' },
      { area: 'local', key: 'count', value: null },
      { area: 'session', key: 'a', value: 'b' },
      { area: 'session', key: null, value: null },
    ])
  })

  it('is used as an object as a browser’s can be', () => {
    const { target, sent } = frame({ local: [['a', '1'], ['__proto__', 'x']], session: [] })
    const storage = target.localStorage
    expect(storage).toBeInstanceOf(Storage)
    storage.theme = 'dark'
    expect(storage.theme).toBe('dark')
    expect(storage.missing).toBeUndefined()
    expect([storage.length, storage.key(0), storage.key(9)]).toEqual([3, 'a', null])
    expect(Object.keys(storage)).toEqual(['a', '__proto__', 'theme'])
    expect(storage.getItem('__proto__')).toBe('x')
    expect('theme' in storage).toBe(true)
    delete storage.theme
    expect('theme' in storage).toBe(false)
    // A stored key does not take the place of a method.
    storage.setItem('getItem', 'mine')
    expect(storage.getItem('getItem')).toBe('mine')
    expect(sent.map(({ key, value }) => [key, value])).toEqual([['theme', 'dark'], ['theme', null], ['getItem', 'mine']])
  })

  it('is full at its limit, and keeps what it had', () => {
    const { target, sent } = frame()
    const storage = target.localStorage
    storage.setItem('a', 'x'.repeat(MAX_APP_STORAGE - 1))
    let error: unknown
    try {
      storage.setItem('b', '')
    } catch (thrown) {
      error = thrown
    }
    expect((error as DOMException).name).toBe('QuotaExceededError')
    expect(storage.length).toBe(1)
    storage.setItem('a', 'small')
    storage.setItem('b', 'fits now')
    expect(sent.at(-1)).toEqual({ area: 'local', key: 'b', value: 'fits now' })
  })

  it('takes in what another frame of the app wrote, with a storage event', () => {
    const { target, sent, receive } = frame({ local: [['a', '1']], session: [] })
    const heard: (string | null | boolean)[][] = []
    const listen = (event: StorageEvent) => heard.push([event.key, event.oldValue, event.newValue, event.storageArea === target.localStorage])
    window.addEventListener('storage', listen)
    receive({ area: 'local', key: 'a', value: '2' })
    receive({ area: 'local', key: null, value: null })
    window.removeEventListener('storage', listen)
    expect(heard).toEqual([['a', '1', '2', true], [null, null, null, true]])
    expect(target.localStorage.length).toBe(0)
    expect(sent).toEqual([])
  })
})

describe('what the dashboard keeps for an app', () => {
  const local = (key: string | null, value: string | null): StorageChange => ({ area: 'local', key, value })

  beforeEach(() => {
    localStorage.clear()
    resetAppStorage()
  })
  afterEach(() => vi.restoreAllMocks())

  it('is there for its next frame, and after a restart only what was in localStorage', () => {
    const first = openAppStorage('meal-prep', vi.fn())
    first.write(local('__proto__', 'x'))
    first.write(local('count', '1'))
    first.write({ area: 'session', key: 'tab', value: 'a' })
    first.close()
    const kept = { local: [['__proto__', 'x'], ['count', '1']], session: [['tab', 'a']] }
    expect(openAppStorage('meal-prep', vi.fn()).read()).toEqual(kept)
    resetAppStorage()
    expect(openAppStorage('meal-prep', vi.fn()).read()).toEqual({ ...kept, session: [] })
  })

  it('is out of reach of another app, and leaves the dashboard’s own storage alone', () => {
    localStorage.setItem('hundredfold-settings', 'ours')
    const app = openAppStorage('meal-prep', vi.fn())
    app.write(local('hundredfold-settings', 'theirs'))
    expect(openAppStorage('other-app', vi.fn()).read()).toEqual(EMPTY)
    app.write(local(null, null))
    expect(Object.keys(localStorage)).toEqual(['hundredfold-settings'])
    expect(localStorage.getItem('hundredfold-settings')).toBe('ours')
  })

  it('goes to the app’s other open frames, and to no other app', () => {
    const [writer, sibling, closed, stranger] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()]
    const app = openAppStorage('meal-prep', writer)
    openAppStorage('meal-prep', sibling)
    openAppStorage('meal-prep', closed).close()
    openAppStorage('other-app', stranger)
    app.write(local('a', '1'))
    expect(sibling).toHaveBeenCalledExactlyOnceWith(local('a', '1'))
    for (const silent of [writer, closed, stranger]) expect(silent).not.toHaveBeenCalled()
  })

  it('is bounded whatever a frame sends, as counted and as written', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const app = openAppStorage('meal-prep', vi.fn())
    app.write(local('a', 'x'.repeat(MAX_APP_STORAGE)))
    // Each of these is six characters once written.
    app.write(local('b', '\u0000'.repeat(MAX_APP_STORAGE / 2)))
    expect(app.read()).toEqual(EMPTY)
  })

  it('reads as empty when what was kept is damaged', () => {
    for (const damaged of ['{', '{}', '[1,["a"],["b",2]]', 'null']) {
      localStorage.setItem(`${APP_STORAGE_PREFIX}meal-prep`, damaged)
      expect(openAppStorage('meal-prep', vi.fn()).read()).toEqual(EMPTY)
    }
  })
})
