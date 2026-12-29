import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appStorageKey } from '@/lib/app-storage-keys'
import { gatewayTransport, installGatewayTransport } from '@/lib/gateway-transport'
import { switchProfileBoundStorage } from '@/lib/native-gateway-layout'
import { MAX_ALL_WRITTEN, openAppStorage, resetAppStorage } from '../app-storage'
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
      localStorage.setItem(appStorageKey('meal-prep', gatewayTransport().profile.id), damaged)
      expect(openAppStorage('meal-prep', vi.fn()).read()).toEqual(EMPTY)
    }
  })
  /** Opens the storage as it is on the gateway `id`. */
  function openOn(id: string, appId: string) {
    const plain = gatewayTransport()
    const restore = installGatewayTransport({ ...plain, profile: { ...plain.profile, id } })
    const opened = openAppStorage(appId, vi.fn())
    restore()
    return opened
  }

  it('is another on another gateway, also for a frame still open after a switch', () => {
    const onA = openOn('native:a', 'meal-prep')
    const onB = openOn('native:b', 'meal-prep')
    onA.write(local('count', 'a'))
    onA.write({ area: 'session', key: 'tab', value: 'a' })
    expect(onB.read()).toEqual(EMPTY)
    onB.write(local('count', 'b'))
    expect(onA.read().local).toEqual([['count', 'a']])
  })

  it('never costs the dashboard its tabs or drafts on a gateway switch, however full the apps are', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // What WebKit allows when any of it needs two bytes a character.
    const QUOTA = 2_600_000
    const plain = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      let size = key.length + value.length
      for (const held of Object.keys(this)) if (held !== key) size += held.length + this.getItem(held)!.length
      if (size > QUOTA) throw new DOMException('full', 'QuotaExceededError')
      plain.call(this, key, value)
    })
    const gateways = ['native:a', 'native:b', 'native:c']
    const kept = (id: string) => ({ 'hundredfold-chat-tabs': `["${id}"]`, 'hundredfold:note-draft:v1:x': `${id} ${'draft '.repeat(10_000)}` })
    const visit = (from: string | undefined, to: string) => switchProfileBoundStorage(localStorage, from, to)
    let at: string | undefined
    for (const id of gateways) {
      visit(at, id)
      at = id
      for (const [key, value] of Object.entries(kept(id))) localStorage.setItem(key, value)
      for (const app of ['one', 'two', 'three']) openOn(id, `app-${app}`).write(local('a', '"'.repeat(254_000)))
    }
    for (const id of [...gateways, ...gateways]) {
      visit(at, id)
      at = id
      for (const [key, value] of Object.entries(kept(id))) expect(localStorage.getItem(key) === value, `${key} on ${id}`).toBe(true)
    }
    const apps = Object.keys(localStorage).filter((key) => key.startsWith('hundredfold.app-storage:'))
    expect(apps.length).toBeGreaterThan(0)
    expect(apps.reduce((size, key) => size + key.length + localStorage.getItem(key)!.length, 0)).toBeLessThanOrEqual(MAX_ALL_WRITTEN)
  })
})
