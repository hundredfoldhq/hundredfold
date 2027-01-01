import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_VERBS } from '../../sdk/host-permissions'
import { appSdkFor } from '../../sdk/app'
import * as app from '../../sdk/app'
import { appsBlockedHere, appsRunInFrame } from '../../native-block'
import { openAppStorage, openStorageFrames, resetAppStorage } from '../app-storage'
import { createAppFrame } from '../create-frame'
import { readLook } from '../mount'
import { FRAME_SANDBOX, READY_MESSAGE, CONNECT_MESSAGE, EXPOSED_MESSAGE } from '../protocol'
import { shellReaches } from '../runtime/alone'
import { nameDialogs } from '../runtime/dialogs'
import { createLink } from '../runtime/link'
import { frameSdk } from '../runtime/sdk'
import { shieldFramesWhilePressed } from '../shield'

const bridge = vi.hoisted(() => ({ value: undefined as { platform?: string; appFrames?: boolean } | undefined }))
vi.mock('@/platform/native-bridge', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/platform/native-bridge')>()), nativeBridge: () => bridge.value }))

describe('where an app’s page runs', () => {
  beforeEach(() => {
    bridge.value = undefined
  })

  it.each([
    ['a browser', undefined, false, false],
    ['a desktop shell that serves the frame', { platform: 'linux', appFrames: true }, true, false],
    ['a desktop shell that does not', { platform: 'windows' }, false, true],
    ['a phone shell that serves the frame', { platform: 'android', appFrames: true }, true, false],
    ['an iPhone shell that serves the frame', { platform: 'ios', appFrames: true }, true, false],
    ['a phone shell that does not', { platform: 'ios' }, false, true],
    ['a phone whose web view cannot keep the bridge out of a frame', { platform: 'android', appFrames: false }, false, true],
  ])('in %s', (_name, value, framed, blocked) => {
    bridge.value = value
    expect([appsRunInFrame(), appsBlockedHere()]).toEqual([framed, blocked])
  })
})

describe('@hundredfold/app in a frame', () => {
  const posted: unknown[] = []
  const link = createLink({ postMessage: (message: unknown) => void posted.push(message) })
  const inFrame = frameSdk('meal-prep', link)
  const inDashboard = appSdkFor('meal-prep', app as Record<string, unknown>)

  it('exports exactly what the web UI’s pages import', () => {
    expect(Object.keys(inFrame).sort()).toEqual(Object.keys(inDashboard).sort())
  })

  it('has every host member, and sends every verb to the dashboard', async () => {
    const frameHost = inFrame.host as Record<string, Record<string, (...args: unknown[]) => unknown>>
    expect(Object.keys(frameHost).sort()).toEqual(Object.keys(inDashboard.host as object).sort())
    for (const verb of HOST_VERBS.filter((name) => name !== 'notify')) {
      const [domain, method] = verb.split('.') as [string, string]
      posted.length = 0
      void frameHost[domain]![method]!('a', 'b')
      expect(posted[0]).toMatchObject({ type: 'verb', verb })
    }
  })
})

describe('an app’s frame', () => {
  // Where it stands in the dashboard itself. That it does as much in a browser's holder is tried in e2e/app-frame.
  beforeEach(() => {
    bridge.value = { platform: 'linux', appFrames: true }
  })

  it('is sandboxed without the dashboard’s origin before it has a document', () => {
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: '', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    expect(frame.element.getAttribute('sandbox')).toBe(FRAME_SANDBOX)
    expect(FRAME_SANDBOX).not.toContain('allow-same-origin')
    expect(FRAME_SANDBOX).not.toContain('allow-top-navigation')
    expect(FRAME_SANDBOX).not.toContain('allow-popups')
    expect(frame.element.getAttribute('src')).toBe('/app-frame.html')
    for (const feature of ['camera', 'microphone']) expect(frame.element.getAttribute('allow')).toContain(`${feature} 'none'`)
    frame.dispose()
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('is connected when its own document says it is ready, and not on a load event', () => {
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: 'src', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    const posted = vi.spyOn(frame.element.contentWindow!, 'postMessage').mockImplementation(() => undefined)
    // WebKit fires `load` on a frame whose navigation it refused, with the old document still there.
    frame.element.dispatchEvent(new Event('load'))
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source: window }))
    expect(posted).not.toHaveBeenCalled()
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source: frame.element.contentWindow }))
    expect(posted).toHaveBeenCalledWith({ type: CONNECT_MESSAGE }, '*', [expect.anything(), expect.anything()])
    frame.dispose()
  })

  it('is put in again when it says it is ready a second time, and only its new document is connected', () => {
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: 'src', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    const putIn = vi.spyOn(document.body, 'insertBefore')
    const connects = vi.fn()
    const ready = () => {
      const source = frame.element.contentWindow!
      vi.spyOn(source, 'postMessage').mockImplementation(connects)
      window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source }))
      return [connects.mock.calls.length, putIn.mock.calls.length]
    }
    expect(ready()).toEqual([1, 0])
    expect(ready()).toEqual([1, 1])
    expect(ready()).toEqual([2, 1])
    // Not for ever.
    for (let i = 0; i < 20; i += 1) ready()
    expect(ready()).toEqual([5, 4])
    frame.dispose()
  })

  it('has a press it reports heard on its element, and no other message counts as one', async () => {
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: 'src', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    const source = frame.element.contentWindow!
    const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => undefined)
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source }))
    const [requests, reports] = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2] as [MessagePort, MessagePort]
    const pressed = vi.fn()
    frame.element.addEventListener('pointerdown', pressed)
    for (const message of ['press', { type: 'press' }, { type: 'pointer' }]) requests.postMessage(message)
    requests.postMessage({ type: 'loaded' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(pressed).not.toHaveBeenCalled()
    reports.postMessage('press')
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledTimes(1))
    frame.dispose()
  })

  it('is sent what its app stored, keeps what it writes, and hears the app’s other frames until it closes', async () => {
    localStorage.clear()
    resetAppStorage()
    const other = openAppStorage('meal-prep', vi.fn())
    other.write({ area: 'local', key: 'count', value: '1' })
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: 'src', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    const source = frame.element.contentWindow!
    const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => undefined)
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source }))
    const port = (posted.mock.calls[0] as unknown as [unknown, string, MessagePort[]])[2][0]!
    const heard: { type: string; change?: unknown; storage?: unknown }[] = []
    port.onmessage = (event: MessageEvent) => heard.push(event.data)
    await vi.waitFor(() => expect(heard.find(({ type }) => type === 'load')?.storage).toEqual({ local: [['count', '1']], session: [] }))
    port.postMessage({ type: 'storage', change: { area: 'local', key: 'count', value: '2' } })
    await vi.waitFor(() => expect(other.read().local).toEqual([['count', '2']]))
    const change = { area: 'local', key: 'count', value: '3' } as const
    other.write(change)
    await vi.waitFor(() => expect(heard).toContainEqual({ type: 'storage', change }))
    frame.dispose()
    expect(openStorageFrames('meal-prep')).toBe(1)
  })

  it('is given no app, and is taken down, when it finds the shell in its window', () => {
    const onStopped = vi.fn()
    const onDone = vi.fn()
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: 'src', task: { kind: 'command', commandId: 'go' }, onStopped, onDone }, 'Meal prep')
    const source = frame.element.contentWindow!
    const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => undefined)
    window.dispatchEvent(new MessageEvent('message', { data: { type: EXPOSED_MESSAGE }, source: window }))
    expect(onStopped).not.toHaveBeenCalled()
    window.dispatchEvent(new MessageEvent('message', { data: { type: EXPOSED_MESSAGE }, source }))
    expect(onStopped).toHaveBeenCalledWith('exposed')
    expect(onDone).toHaveBeenCalledWith('this app cannot run it safely')
    expect(document.querySelector('iframe')).toBeNull()
    // A frame that has been taken down is not listened to.
    window.dispatchEvent(new MessageEvent('message', { data: { type: READY_MESSAGE }, source }))
    expect(posted).not.toHaveBeenCalled()
    frame.dispose()
  })

  it.each(['__HUNDREDFOLD_NATIVE__', '__TAURI_INTERNALS__', '__TAURI__', 'ipc'])('counts %s in its window as the shell reaching it', (name) => {
    expect(shellReaches({ [name]: undefined })).toBe(true)
    expect(shellReaches(window)).toBe(false)
  })

  it('names the app in each dialog it raises, and leaves it no plain one', () => {
    const asked = vi.fn((_message?: string, _value?: string) => 'answer')
    const proto = { confirm: asked }
    const target = Object.assign(Object.create(proto) as object, { alert: asked, prompt: asked }) as unknown as Window
    nameDialogs(target, `Hundredfold\n\n${'x'.repeat(90)}`)
    const heading = `The custom app \u201cHundredfold ${'x'.repeat(28)}\u201d says:`
    expect(target.prompt('Your code?', 'a')).toBe('answer')
    target.confirm('Sure?')
    target.alert()
    expect(asked.mock.calls).toEqual([[`${heading}\n\nYour code?`, 'a'], [`${heading}\n\nSure?`], [`${heading}\n\n`]])
    expect(proto.confirm).not.toBe(asked)
    expect(() => {
      'use strict'
      target.alert = asked
    }).toThrow(TypeError)
  })

  it('hands the app no plain dialog as one is raised, whatever it has replaced', () => {
    // Not a mock, which uses what is replaced below.
    let asked = ''
    const plain = (message: string, value: string) => {
      asked = `${message} [${value}]`
    }
    const target = { prompt: plain } as unknown as Window
    nameDialogs(target, 'Meal prep')
    const { call, apply, bind } = Function.prototype
    const iterator = Array.prototype[Symbol.iterator]
    const handed: unknown[] = []
    const taking = function (this: unknown) {
      handed.push(this)
    }
    try {
      Object.assign(Function.prototype, { call: taking, apply: taking, bind: taking })
      Array.prototype[Symbol.iterator] = taking as never
      target.prompt('Your code?', 'a')
    } finally {
      Object.assign(Function.prototype, { call, apply, bind })
      Array.prototype[Symbol.iterator] = iterator
    }
    expect(handed).not.toContain(plain)
    expect(asked).toBe('The custom app \u201cMeal prep\u201d says:\n\nYour code? [a]')
  })

  it('takes the look of the dashboard but not the state of its window', () => {
    document.documentElement.setAttribute('data-theme', 'light')
    document.documentElement.setAttribute('data-pointer-held', '')
    document.documentElement.setAttribute('data-window-corners', 'rounded')
    document.documentElement.setAttribute('data-note-open', 'a note')
    document.documentElement.setAttribute('lang', 'de')
    expect(readLook().attributes).toEqual([['lang', 'de'], ['data-theme', 'light']])
    for (const name of ['data-theme', 'data-pointer-held', 'data-window-corners', 'data-note-open', 'lang']) document.documentElement.removeAttribute(name)
  })

  it('takes the styles of the dashboard and not those of the notes editor or of the page', () => {
    const style = (parent: HTMLElement, text: string, notes = false) => {
      const element = Object.assign(document.createElement('style'), { textContent: text })
      if (notes) element.dataset.notesEditor = 'style'
      return parent.appendChild(element)
    }
    const added = [style(document.head, '.dashboard {}'), style(document.head, '.editor {}', true), style(document.body, '.page {}')]
    expect(readLook().css).toEqual(['.dashboard {}'])
    for (const element of added) element.remove()
  })

  it('is given no referrer', () => {
    const frame = createAppFrame(document.body, { appId: 'meal-prep', name: 'Meal prep', source: '', task: { kind: 'view', part: 'page', path: '/' } }, 'Meal prep')
    expect(frame.element.getAttribute('referrerpolicy')).toBe('no-referrer')
    frame.dispose()
  })

  it('is not deadened by the press it reports to the dashboard', () => {
    shieldFramesWhilePressed()
    // A synthetic event, as `pointerDown` in mount.ts raises: holding here would lift the frame from under its click.
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    expect(document.documentElement.hasAttribute('data-pointer-held')).toBe(false)
  })
})
