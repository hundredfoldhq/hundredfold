import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepKeys } from '../runtime/keys'

// No event a test raises is the browser's own, which is all that is listened to otherwise. That is tried in e2e/app-frame.
const start = () => keepKeys((type, heard) => window.addEventListener(type, heard, true))
let keys: ReturnType<typeof start>
const typeIn = vi.fn((_command: string, _ui?: boolean, text?: string) => {
  field.value += text
  return true
})
document.execCommand = typeIn
let field: HTMLInputElement
const windowHas = vi.spyOn(document, 'hasFocus')
/** What the app has heard. */
let heard: string[]
const hear = (event: Event) => heard.push(`${event.type} ${(event as KeyboardEvent).key ?? ''}`.trim())
const HEARD = ['keydown', 'keyup', 'paste', 'input'] as const

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.advanceTimersByTime(5000)
  windowHas.mockReturnValue(true)
  keys = start()
  heard = []
  field = document.body.appendChild(document.createElement('input'))
  field.focus()
  for (const type of HEARD) window.addEventListener(type, hear, true)
})

afterEach(() => {
  keys.left()
  keys.whose('here')
  for (const type of HEARD) window.removeEventListener(type, hear, true)
  document.body.replaceChildren()
  typeIn.mockClear()
  vi.useRealTimers()
})

/** Presses a key in the field. Returns whether the browser would have gone on to do what it does. */
const press = (key: string, more: KeyboardEventInit = {}) => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }))

describe('the keys typed in a frame', () => {
  it('are the app’s when the dashboard has not said otherwise', () => {
    keys.came()
    expect(press('a')).toBe(true)
    expect(heard).toEqual(['keydown a'])
    keys.left()
    keys.whose('elsewhere')
    keys.whose('here')
    keys.came()
    expect(press('b')).toBe(true)
  })

  it('wait while the person is using something else, and are the app’s, in order, once the keyboard is', () => {
    keys.whose('elsewhere')
    keys.came()
    expect(press('a')).toBe(false)
    field.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }))
    expect(press('b')).toBe(false)
    expect(heard).toEqual([])
    keys.whose('here')
    expect(heard).toEqual(['keydown a', 'keyup a', 'keydown b'])
    expect(field.value).toBe('ab')
    expect(press('c')).toBe(true)
  })

  it('are the app’s no sooner for what it makes of lists', () => {
    const own = Array.prototype[Symbol.iterator]
    let seen = 0
    const see = function (this: unknown[]) {
      if (this[0] instanceof KeyboardEvent) seen += 1
      return own.call(this)
    }
    const typed = ['a', 'b', 'c'].map((key) => new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    keys.whose('elsewhere')
    keys.came()
    Array.prototype[Symbol.iterator] = see as typeof own
    for (let at = 0; at < typed.length; at += 1) field.dispatchEvent(typed[at]!)
    Array.prototype[Symbol.iterator] = own
    expect(seen).toBe(0)
    keys.whose('here')
    expect(field.value).toBe('abc')
  })

  it('wait on when the page has been held up', () => {
    keys.whose('elsewhere')
    keys.came()
    expect(press('a')).toBe(false)
    // However long it was: what is due by then is done once, and what was said meanwhile is heard next.
    vi.runOnlyPendingTimers()
    expect(press('b')).toBe(false)
    vi.runAllTimers()
    expect(field.value).toBe('ab')
  })

  it('wait again a while after a press in it, until it is said that they are the app’s', () => {
    keys.whose('elsewhere')
    keys.pressed()
    vi.advanceTimersByTime(1000)
    keys.came()
    expect(press('a')).toBe(false)
    keys.whose('here')
    expect(field.value).toBe('a')
  })

  it('are not typed again when the app uses them', () => {
    const use = (event: Event) => event.preventDefault()
    field.addEventListener('keydown', use)
    keys.whose('elsewhere')
    keys.came()
    press('a')
    keys.whose('here')
    expect(heard).toEqual(['keydown a'])
    expect(field.value).toBe('')
  })

  it('are not the app’s when the keyboard goes back', () => {
    keys.whose('elsewhere')
    keys.came()
    press('a')
    expect(keys.left()).toBe(true)
    keys.whose('here')
    vi.runAllTimers()
    expect(heard).toEqual([])
    expect(field.value).toBe('')
  })

  it('wait too when the frame is not told that it has the keyboard, and are nobody’s here once it has gone back', () => {
    keys.whose('elsewhere')
    expect(press('a')).toBe(false)
    expect(heard).toEqual([])
    keys.whose('here')
    expect(field.value).toBe('a')
    keys.whose('elsewhere')
    windowHas.mockReturnValue(false)
    expect(press('b')).toBe(false)
    vi.runAllTimers()
    keys.whose('here')
    expect(field.value).toBe('a')
    expect(press('c')).toBe(true)
  })

  it('do not wait for long', () => {
    keys.whose('elsewhere')
    keys.came()
    press('a')
    vi.advanceTimersByTime(300)
    expect(field.value).toBe('a')
    expect(press('b')).toBe(true)
  })

  it('are the app’s at once after a press in it, whichever comes first', () => {
    keys.whose('elsewhere')
    keys.pressed()
    keys.whose('elsewhere')
    keys.came()
    expect(press('a')).toBe(true)
    keys.left()
    vi.advanceTimersByTime(1000)
    keys.came()
    expect(press('b')).toBe(false)
    keys.pressed()
    expect(press('c')).toBe(true)
    expect(heard).toEqual(['keydown a', 'keydown c'])
  })

  it('do not wait when they are a shortcut', () => {
    keys.whose('elsewhere')
    keys.came()
    for (const held of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) expect(press('k', held)).toBe(true)
    for (const key of ['Tab', 'Escape', 'F1', 'F5', 'ArrowDown']) expect(press(key)).toBe(true)
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
    expect(heard).toHaveLength(9)
    expect(field.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }))).toBe(false)
    expect(heard).toHaveLength(9)
  })
})
