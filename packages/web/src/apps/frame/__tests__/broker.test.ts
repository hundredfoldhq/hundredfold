import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageHost } from '../../sdk/host'
import { dispatchHostEvent, resetHostEvents } from '../../sdk/host-events'
import { createAppBroker, type BrokerDeps, type BrokerSocket } from '../broker'
import { frameKeys } from '../forwarded-keys'
import { claimKey, resetPerson } from '../person'
import type { ToFrame } from '../protocol'

/**
 * The broker is what stands between an app's code and the dashboard. Every message here is one hostile code could send:
 * what matters is which gateway address, if any, comes out the other side.
 */
let sent: ToFrame[]
let requested: { path: string; init: RequestInit }[]
let sockets: (BrokerSocket & { path: string; closed: boolean })[]
let verbs: unknown[][]
let focused: boolean
let activated: boolean
let opens: number
let navigations: number
let deps: BrokerDeps

function verb(name: string) {
  return async (...args: unknown[]) => {
    verbs.push([name, ...args])
    return `answer of ${name}`
  }
}

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  // An installed app, whose shortcuts differ in some from a browser's.
  vi.stubGlobal('__HUNDREDFOLD_NATIVE__', { platform: 'linux' })
  resetHostEvents()
  resetPerson()
  sent = []
  requested = []
  sockets = []
  verbs = []
  focused = true
  activated = true
  opens = 1
  navigations = 100
  const host = {
    todos: { list: verb('todos.list'), create: verb('todos.create'), comment: verb('todos.comment') },
    sessions: { spawn: verb('sessions.spawn') },
    employees: { list: verb('employees.list') },
    notes: { list: verb('notes.list'), read: verb('notes.read'), create: verb('notes.create') },
    connectors: { send: verb('connectors.send') },
    cron: { jobs: verb('cron.jobs'), runs: verb('cron.runs') },
    knowledge: { search: verb('knowledge.search') },
  } as unknown as PageHost
  deps = {
    request: async (path, init) => {
      requested.push({ path, init })
      return new Response('{"result":1}', { status: 200 })
    },
    openSocket: (path) => {
      const socket = { path, closed: false, onopen: null, onmessage: null, onclose: null, onerror: null, close() { this.closed = true } }
      sockets.push(socket)
      return socket
    },
    host,
    navigate: vi.fn(),
    notify: vi.fn(),
    cannot: vi.fn(),
    openExternal: vi.fn(),
    gatewayOrigin: () => 'http://127.0.0.1:8123',
    focused: () => focused,
    claimOpen: () => opens-- > 0,
    claimNavigation: () => navigations-- > 0,
    claimKey,
    activated: () => activated,
    pressKey: vi.fn(),
    store: vi.fn(),
    onLoaded: vi.fn(),
    onDone: vi.fn(),
  }
})

const broker = () => createAppBroker('meal-prep', (message) => sent.push(message), deps)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const replyTo = (id: number) => sent.find((message): message is Extract<ToFrame, { type: 'reply' }> => message.type === 'reply' && message.id === id)

describe('the broker of an app frame', () => {
  it('is made for an app id and nothing else', () => {
    expect(() => createAppBroker('../x', () => undefined, deps)).toThrow(/not an app id/)
  })

  it('carries a server function call to the app it was made for, saying it came from the page', async () => {
    broker().receive({ type: 'call', id: 1, fn: 'startStep', body: '{"id":"a"}', appId: 'other', path: '/api/sessions' })
    await settle()
    expect(requested).toHaveLength(1)
    expect(requested[0]!.path).toBe('/api/apps/meal-prep/call/startStep')
    expect(requested[0]!.init).toMatchObject({ method: 'POST', body: '{"id":"a"}' })
    expect(new Headers(requested[0]!.init.headers).get('X-Hundredfold-Caller-Kind')).toBe('page')
    expect(replyTo(1)?.value).toEqual({ status: 200, body: '{"result":1}' })
  })

  it('writes shared data of its own app only', async () => {
    broker().receive({ type: 'write', id: 2, key: 'steps', op: { op: 'clear' } })
    await settle()
    expect(requested.map((r) => r.path)).toEqual(['/api/apps/meal-prep/shared/steps'])
  })

  it.each(['.', '..', '../other', 'a/b', '%2e%2e', 'a?b', 'a#b', '', 7, null])('refuses %j as a function name or a shared key', async (name) => {
    const b = broker()
    b.receive({ type: 'call', id: 1, fn: name, body: '{}' })
    b.receive({ type: 'write', id: 2, key: name, op: {} })
    await settle()
    expect(requested).toEqual([])
    expect(replyTo(1)?.error).toBeDefined()
    expect(replyTo(2)?.error).toBeDefined()
  })

  it.each([{ type: 'request', id: 1, path: '/api/sessions' }, { type: 'fetch', url: '/api/auth/devices' }, { type: '__proto__' }, { type: 'constructor' }, 'call', null, 12])(
    'ignores %j',
    async (message) => {
      broker().receive(message)
      await settle()
      expect(sent).toEqual([])
      expect(requested).toEqual([])
    },
  )

  it('runs a host verb of the SDK and answers with what it gave', async () => {
    broker().receive({ type: 'verb', id: 3, verb: 'todos.comment', args: ['ABC-1', 'hello'] })
    await settle()
    expect(verbs).toEqual([['todos.comment', 'ABC-1', 'hello']])
    expect(replyTo(3)?.value).toBe('answer of todos.comment')
  })

  it('hands a verb only the fields the SDK declares', async () => {
    const b = broker()
    b.receive({ type: 'verb', id: 1, verb: 'sessions.spawn', args: [{ prompt: 'p', employee: 'e', cwd: '/', source: 'x' }] })
    b.receive({ type: 'verb', id: 2, verb: 'todos.create', args: [{ title: 't', assignee: 'someone', autoStart: true }] })
    await settle()
    expect(verbs).toEqual([['sessions.spawn', { prompt: 'p', employee: 'e' }], ['todos.create', { title: 't' }]])
  })

  it.each([
    ['__proto__', []],
    ['toString', []],
    ['notify', ['x']],
    ['todos.delete', ['ABC-1']],
    ['cron.runs', ['..']],
    ['cron.runs', ['job', '1&x=2']],
    ['todos.comment', ['..', 'body']],
    ['connectors.send', ['.', { channel: 'c', text: 't' }]],
    ['sessions.spawn', ['a string']],
  ])('refuses the verb %s with %j', async (name, args) => {
    broker().receive({ type: 'verb', id: 1, verb: name, args })
    await settle()
    expect(verbs).toEqual([])
    expect(replyTo(1)?.error?.message).toMatch(/not allowed/)
  })

  it('opens the app’s own shared socket, however the frame asks, and closes them all when it goes', () => {
    const b = broker()
    for (let socket = 1; socket <= 6; socket += 1) b.receive({ type: 'socket', socket, action: 'open', path: '/ws' })
    expect(sockets.map((s) => s.path)).toEqual(Array(4).fill('/api/apps/meal-prep/shared'))
    expect(sent.filter((m) => m.type === 'socket' && m.event === 'close')).toHaveLength(2)
    sockets[0]!.onmessage!({ data: '{"type":"snapshot"}' } as MessageEvent)
    expect(sent.at(-1)).toEqual({ type: 'socket', socket: 1, event: 'message', data: '{"type":"snapshot"}' })
    b.dispose()
    expect(sockets.every((s) => s.closed)).toBe(true)
  })

  it('forwards the gateway events the frame listens for, until it goes', () => {
    const b = broker()
    b.receive({ type: 'listen', event: 'session:completed' })
    dispatchHostEvent({ event: 'session:completed', payload: 1 })
    dispatchHostEvent({ event: 'other', payload: 2 })
    b.dispose()
    dispatchHostEvent({ event: 'session:completed', payload: 3 })
    expect(sent).toEqual([{ type: 'event', frame: { event: 'session:completed', payload: 1 } }])
  })

  it('navigates inside the dashboard only', () => {
    const b = broker()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    for (const path of ['https://example.com/', '//example.com/x', '/\\example.com', 'javascript:alert(1)', '']) b.receive({ type: 'navigate', path })
    expect(deps.navigate).not.toHaveBeenCalled()
    b.receive({ type: 'navigate', path: '/apps/meal-prep' })
    expect(deps.navigate).toHaveBeenCalledWith('/apps/meal-prep')
  })

  it('takes no address the dashboard could not afford to remember', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const longest = `/notes/f/${'"'.repeat(1_991)}`
    broker().receive({ type: 'navigate', path: `${longest}"` })
    expect(deps.navigate).not.toHaveBeenCalled()
    broker().receive({ type: 'navigate', path: longest })
    expect(deps.navigate).toHaveBeenCalledExactlyOnceWith(longest)
  })

  it('moves the dashboard only as often as it is let', () => {
    navigations = 2
    const b = broker()
    for (let i = 0; i < 5; i += 1) b.receive({ type: 'navigate', path: `/apps/meal-prep/${i}` })
    expect(deps.navigate).toHaveBeenCalledTimes(2)
  })

  it('opens one link for one turn, and says so for the next', () => {
    const b = broker()
    b.receive({ type: 'open', url: 'https://example.com/a' })
    b.receive({ type: 'open', url: 'https://example.com/b' })
    expect(vi.mocked(deps.openExternal).mock.calls).toEqual([['https://example.com/a']])
    expect(deps.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'One link at a time' }))
  })

  it.each([
    'http://127.0.0.1:8123/apps/meal-prep',
    'http://localhost:8123/',
    'http://LOCALHOST.:8123/',
    'http://app.localhost:8123/',
    'http://127.1:8123/',
    'http://2130706433:8123/',
    'http://0.0.0.0:8123/',
    'http://[::1]:8123/',
    'http://[::ffff:127.0.0.1]:8123/',
    'https://127.0.0.1:8123/',
  ])('does not open the gateway’s own address, spelt %s', (url) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    broker().receive({ type: 'open', url })
    expect(deps.openExternal).not.toHaveBeenCalled()
  })

  it('opens another port of this computer, and another computer on that port', () => {
    opens = 2
    const b = broker()
    b.receive({ type: 'open', url: 'http://localhost:3000/' })
    b.receive({ type: 'open', url: 'http://example.com:8123/' })
    expect(deps.openExternal).toHaveBeenCalledTimes(2)
  })

  it('reads a file of the app’s own assets', async () => {
    broker().receive({ type: 'asset', id: 1, path: 'images/a%20b.png?v=2' })
    await settle()
    expect(requested).toEqual([{ path: '/api/apps/meal-prep/assets/images/a%20b.png', init: { method: 'GET' } }])
    expect(replyTo(1)?.value).toBeDefined()
  })

  it.each(['../app.tsx', 'a/../../b', '%2e%2e/app.tsx', 'a%2f..%2fb', 'a\\b', '', '/etc/passwd', '%'])('refuses the asset path %j', async (path) => {
    broker().receive({ type: 'asset', id: 1, path })
    await settle()
    expect(requested).toEqual([])
    expect(replyTo(1)?.error).toBeDefined()
  })

  it.each([
    ['Ctrl+R, reload', { key: 'r', ctrlKey: true }],
    ['Ctrl+Shift+W, close window', { key: 'W', ctrlKey: true, shiftKey: true }],
    ['Ctrl+K, the prefix of Close All Tabs', { key: 'k', ctrlKey: true }],
    ['Ctrl+Q', { key: 'q', ctrlKey: true }],
    ['Alt+F4', { key: 'F4', altKey: true }],
  ])('does not press %s', (_, pressed) => {
    broker().receive({ type: 'key', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...pressed })
    expect(deps.pressKey).not.toHaveBeenCalled()
  })

  it.each([
    { key: 'w', ctrlKey: true },
    { key: 'P', ctrlKey: true, shiftKey: true },
    { key: 'F1' },
    { key: 'Tab', ctrlKey: true },
    { key: '}', ctrlKey: true, shiftKey: true },
    { key: '3', ctrlKey: true },
    { key: ',', ctrlKey: true },
  ])('presses a shortcut that opens or moves about: %j', (pressed) => {
    broker().receive({ type: 'key', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...pressed })
    expect(deps.pressKey).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Ctrl+W', 'w', 1],
    ['Ctrl+N', 'n', 1],
    ['Ctrl+Tab', 'Tab', 30],
  ])('presses %s, sent fifty times, no more than its turn allows', (_, key, times) => {
    const b = broker()
    for (let i = 0; i < 50; i += 1) b.receive({ type: 'key', key, code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    expect(deps.pressKey).toHaveBeenCalledTimes(times)
  })

  it('presses the shortcuts of a browser in a browser, where some differ', () => {
    vi.stubGlobal('__HUNDREDFOLD_NATIVE__', undefined)
    const strokes = frameKeys().strokes.map(({ key }) => key)
    const b = broker()
    for (const key of ['p', 'w', 'n', 'Tab', '3']) b.receive({ type: 'key', key, code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    expect(deps.pressKey).not.toHaveBeenCalled()
    for (const key of ['k', ',', 'b']) b.receive({ type: 'key', key, code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    expect(deps.pressKey).toHaveBeenCalledTimes(3)
    expect(strokes).toContain('k')
    expect(strokes).not.toContain('p')
  })

  it('presses nothing unless the person has just acted', () => {
    activated = false
    broker().receive({ type: 'key', key: 'p', code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
    expect(deps.pressKey).not.toHaveBeenCalled()
  })

  it('opens a web link only for a click in the focused frame', () => {
    const b = broker()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.useFakeTimers()
    focused = false
    b.receive({ type: 'open', url: 'https://example.com/' })
    vi.runAllTimers()
    vi.useRealTimers()
    focused = true
    activated = false
    b.receive({ type: 'open', url: 'https://example.com/' })
    activated = true
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'hundredfold://pair', 'tauri://localhost/', 'http://tauri.localhost:8080/pair', 'https://TAURI.localhost/', 'not a url']) b.receive({ type: 'open', url })
    expect(deps.openExternal).not.toHaveBeenCalled()
    b.receive({ type: 'open', url: 'https://example.com/a' })
    expect(deps.openExternal).toHaveBeenCalledWith('https://example.com/a')
  })

  it('opens a link whose press is heard of only after it', () => {
    vi.useFakeTimers()
    focused = false
    broker().receive({ type: 'open', url: 'https://example.com/a' })
    expect(deps.openExternal).not.toHaveBeenCalled()
    focused = true
    vi.runAllTimers()
    vi.useRealTimers()
    expect(deps.openExternal).toHaveBeenCalledExactlyOnceWith('https://example.com/a')
  })

  it('presses only held keys, and only for the focused frame', () => {
    const b = broker()
    const press = (key: string, more: object = {}) => b.receive({ type: 'key', key, code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...more })
    for (const key of ['Backspace', 'Delete', 'Enter', 'n', 'c']) press(key)
    for (const key of ['Backspace', 'Delete', 'Enter']) press(key, { ctrlKey: true })
    vi.useFakeTimers()
    focused = false
    press('p', { ctrlKey: true })
    vi.runAllTimers()
    vi.useRealTimers()
    expect(deps.pressKey).not.toHaveBeenCalled()
    focused = true
    press('p', { ctrlKey: true })
    expect(deps.pressKey).toHaveBeenCalledWith({ key: 'p', code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false })
  })

  it('rebuilds a notice from the fields it knows', () => {
    const b = broker()
    b.receive({ type: 'notify', notice: { title: 'Done', level: 'shout', onClick: 'x' } })
    expect(deps.notify).toHaveBeenCalledWith({ title: 'Done', level: 'info' })
  })
})

describe('what an app stores', () => {
  it('is passed on as a write to one of its two areas', () => {
    const changes = [
      { area: 'local', key: 'theme', value: 'dark' },
      { area: 'session', key: 'theme', value: null },
      { area: 'local', key: null, value: null },
    ]
    for (const change of changes) broker().receive({ type: 'storage', change })
    expect(vi.mocked(deps.store).mock.calls.map(([change]) => change)).toEqual(changes)
  })

  it('carries nothing else, and is refused when it is not a write', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    broker().receive({ type: 'storage', change: { area: 'local', key: 'a', value: 'b', appId: 'other-app' } })
    expect(deps.store).toHaveBeenCalledExactlyOnceWith({ area: 'local', key: 'a', value: 'b' })
    const wrong = [undefined, null, 'local', {}, { area: 'dashboard', key: 'a', value: 'b' }, { area: '__proto__', key: 'a', value: 'b' }, { area: 'local', key: null, value: 'b' }, { area: 'local', value: null }, { area: 'local', key: 'a' }, { area: 'local', key: 1, value: 'b' }, { area: 'local', key: 'a', value: {} }]
    for (const change of wrong) broker().receive({ type: 'storage', change })
    expect(deps.store).toHaveBeenCalledOnce()
  })
})
