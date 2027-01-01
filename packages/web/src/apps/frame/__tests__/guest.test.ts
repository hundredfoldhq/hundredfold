import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearHostBridge, registerHostNavigator, registerHostNotificationSink } from '../../sdk/host-bridge'
import { createAppFrame } from '../create-frame'
import { cannotNotice, noteLink, type FrameGuest } from '../guest'
import { resetPerson } from '../person'
import { READY_MESSAGE } from '../protocol'

const bridge = vi.hoisted(() => ({ value: undefined as { platform?: string; appFrames?: boolean } | undefined }))
vi.mock('@/platform/native-bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/platform/native-bridge')>()), nativeBridge: () => bridge.value }))

describe('an address an app in a note asks for', () => {
  it.each([
    ['/apps/meal-prep', '/'],
    ['/apps/meal-prep/', '/'],
    ['/apps/meal-prep/freezer', '/freezer'],
    ['/apps/meal-prep/freezer/2?sort=old#top', '/freezer/2'],
    ['/apps/fuel/../meal-prep/freezer', '/freezer'],
    ['/apps//meal-prep//freezer', '/freezer'],
    ['/apps/meal%2Dprep/a%20b', '/a%20b'],
  ])('is a page of its own: %s', (asked, path) => {
    expect(noteLink('meal-prep', asked)).toEqual({ kind: 'own', path })
  })

  it.each(['/apps/fuel', '/apps/meal-prep/../fuel/log', '/apps/meal-prep/%2e%2e/fuel', '/%61pps/fuel', '/Apps/fuel', '/x/..//apps/fuel', '/apps//fuel', '/apps', '/apps/Meal-Prep', '/apps/meal-prep2', '/apps/%E0%A4%A'])(
    'is another app’s, however it is written: %s',
    (asked) => {
      expect(noteLink('meal-prep', asked)).toEqual({ kind: 'app' })
    },
  )

  it.each([
    ['/todos?status=open#first', '/todos?status=open#first'],
    ['/apps/../settings', '/settings'],
    ['/apps/meal-prep/../../settings/%61pps', '/settings/%61pps'],
    ['/x/..//example.com', '/example.com'],
    ['/', '/'],
  ])('is a page of the dashboard, and is opened as it was judged: %s', (asked, address) => {
    expect(noteLink('meal-prep', asked)).toEqual({ kind: 'page', address })
  })
})

describe('what an app in a frame cannot do', () => {
  it.each([
    ['save', true, false, /in a note/, /tab of its own/],
    ['save', true, true, /in a note/, /in a browser/],
    ['save', false, true, /installed app/, /in a browser/],
    ['open', true, false, /in a note/, /^mailto:a@example\.com$/],
    ['open', false, true, /installed app/, /^mailto:a@example\.com$/],
  ] as const)('is said by where it is: %s, in a note %s, installed %s', (what, note, installed, title, description) => {
    const notice = cannotNotice(what, 'mailto:a@example.com', { note, installed })
    expect(notice.title).toMatch(title)
    expect(notice.description).toMatch(description)
  })
})

describe('an app’s frame in a note', () => {
  let frame: ReturnType<typeof createAppFrame>
  const went = vi.fn()
  const notified = vi.fn()
  const guest = { moved: vi.fn(), pressed: vi.fn(), using: vi.fn(), left: vi.fn(), stopped: vi.fn() } satisfies FrameGuest
  let pressed = true

  /** The frame as it is once it is connected: what it says of its app, and of the person. */
  function connected(inNote: FrameGuest | undefined): { requests: MessagePort; reports: MessagePort } {
    frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: '', task: { kind: 'view', part: 'page', path: '/' }, guest: inNote }, 'Meal prep')
    const source = frame.element.contentWindow!
    const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => undefined)
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source }))
    const [requests, reports] = (posted.mock.calls[0] as unknown as [unknown, string, [MessagePort, MessagePort]])[2]
    return { requests, reports }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 90))

  beforeEach(() => {
    vi.clearAllMocks()
    resetPerson()
    bridge.value = { platform: 'linux', appFrames: true }
    pressed = true
    Object.defineProperty(navigator, 'userActivation', { configurable: true, value: { get isActive() { return pressed } } })
    registerHostNavigator(went)
    registerHostNotificationSink(notified)
  })
  afterEach(() => {
    frame.dispose()
    clearHostBridge()
    Reflect.deleteProperty(navigator, 'userActivation')
  })

  it('moves itself about without moving the dashboard, and opens no other app', async () => {
    const { requests } = connected(guest)
    requests.postMessage({ type: 'navigate', path: '/apps/meal-prep/freezer' })
    requests.postMessage({ type: 'navigate', path: '/apps/meal-prep/../fuel' })
    await settle()
    expect(guest.moved.mock.calls).toEqual([['/freezer']])
    expect(notified.mock.calls).toEqual([[expect.objectContaining({ title: 'Open that app from the sidebar' })]])
    expect(went).not.toHaveBeenCalled()
  })

  it('opens another page of the dashboard only for somebody who is using it just then', async () => {
    const { requests, reports } = connected(guest)
    requests.postMessage({ type: 'navigate', path: '/todos' })
    await settle()
    expect(went).not.toHaveBeenCalled()
    reports.postMessage('press')
    reports.postMessage('came')
    frame.element.focus()
    await settle()
    requests.postMessage({ type: 'navigate', path: '/apps/../todos' })
    await settle()
    expect(went.mock.calls).toEqual([['/todos']])
    pressed = false
    requests.postMessage({ type: 'navigate', path: '/settings' })
    await settle()
    expect(went).toHaveBeenCalledTimes(1)
  })

  it('has its presses told to the note, and not raised where the note’s editor would hear them', async () => {
    const heard = vi.fn()
    document.body.addEventListener('pointerdown', heard)
    connected(guest).reports.postMessage('press')
    await vi.waitFor(() => expect(guest.pressed).toHaveBeenCalledTimes(1))
    expect(heard).not.toHaveBeenCalled()
    document.body.removeEventListener('pointerdown', heard)
  })

  it('moves the dashboard as it always has where it is in no note', async () => {
    const { requests } = connected(undefined)
    requests.postMessage({ type: 'navigate', path: '/apps/fuel/log' })
    await settle()
    expect(went.mock.calls).toEqual([['/apps/fuel/log']])
  })

  it('says what it cannot do by where it is', async () => {
    connected(guest).requests.postMessage({ type: 'cannot', what: 'open', address: 'tel:100' })
    await vi.waitFor(() => expect(notified).toHaveBeenCalledWith(expect.objectContaining({ title: 'Only web links open from an app in a note', description: 'tel:100' })))
  })
})
