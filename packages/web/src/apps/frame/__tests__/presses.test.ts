import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reportPerson } from '../runtime/presses'

const tell = vi.fn<(report: string) => void>()
const port = { postMessage: tell, onmessage: null } as unknown as MessagePort
const windowHas = vi.spyOn(document, 'hasFocus').mockReturnValue(false)

// No event a test raises is the browser's own, which is all that is listened to otherwise. That is tried in e2e/app-frame.
reportPerson(port, (type, heard) => window.addEventListener(type, heard, true))

beforeEach(() => tell.mockClear())

function told(...events: Event[]): string[] {
  tell.mockClear()
  for (const event of events) window.dispatchEvent(event)
  return tell.mock.calls.map(([report]) => report)
}

const pointer = (type: string, pointerType = 'touch') => new PointerEvent(type, { pointerType })
const tab = (more: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: 'Tab', cancelable: true, ...more })

describe('what a frame tells of the person', () => {
  it('is a press as a mouse goes down, and as a touch is lifted or held for a menu, but not as one scrolls', () => {
    expect(told(pointer('pointerdown', 'mouse'), new MouseEvent('contextmenu'), pointer('pointerup', 'mouse'))).toEqual(['press'])
    expect(told(pointer('pointerdown'))).toEqual([])
    expect(told(pointer('pointerup'), pointer('pointerup'))).toEqual(['press'])
    expect(told(pointer('pointerdown'), new MouseEvent('contextmenu'), pointer('pointercancel'))).toEqual(['press'])
    expect(told(pointer('pointerdown'), pointer('pointercancel'), pointer('pointerup'))).toEqual([])
  })

  it('is one for each press, also when only its mouse event comes, as in WebKit after a drag', () => {
    const mouse = new MouseEvent('mousedown')
    expect(told(mouse)).toEqual(['press'])
    expect(told(pointer('pointerdown', 'mouse'), mouse, pointer('pointerup', 'mouse'))).toEqual(['press'])
    // The app prevented the first, which then has no mouse event.
    expect(told(pointer('pointerdown', 'mouse'), pointer('pointerup', 'mouse'), mouse)).toEqual(['press', 'press'])
    // A tap has its mouse events last.
    expect(told(pointer('pointerdown'), pointer('pointerup'), mouse)).toEqual(['press'])
    // What was pressed is dragged away.
    expect(told(pointer('pointerdown', 'mouse'), mouse, pointer('pointercancel', 'mouse'))).toEqual(['press'])
    expect(told(mouse)).toEqual(['press'])
  })

  it('is the window getting and losing the keyboard, and not a field', () => {
    const field = document.body.appendChild(document.createElement('input'))
    field.dispatchEvent(new FocusEvent('focus'))
    field.dispatchEvent(new FocusEvent('blur'))
    expect(tell).not.toHaveBeenCalled()
    expect(told(new FocusEvent('focus'), new FocusEvent('blur'))).toEqual(['came', 'left'])
  })

  it('is that it went by Tab, unless Tab was held with another key, was used in here, or was a while ago', async () => {
    expect(told(tab(), new FocusEvent('blur'))).toEqual(['tabbed'])
    expect(told(new FocusEvent('blur'))).toEqual(['left'])
    expect(told(tab({ ctrlKey: true }), new FocusEvent('blur'))).toEqual(['left'])
    expect(told(tab(), new FocusEvent('focusin'), new FocusEvent('blur'))).toEqual(['left'])
    expect(told(tab(), new KeyboardEvent('keydown', { key: 'a' }), new FocusEvent('blur'))).toEqual(['left'])
    const used = tab()
    used.preventDefault()
    expect(told(used, new FocusEvent('blur'))).toEqual(['left'])
    window.dispatchEvent(tab())
    await new Promise((resolve) => setTimeout(resolve, 320))
    expect(told(new FocusEvent('blur'))).toEqual(['left'])
  })

  it('is that they leave by Escape: once where the app had no use for it, and twice whatever it does', async () => {
    const escape = (more: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, ...more })
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const pressed = async (event: KeyboardEvent) => {
      tell.mockClear()
      window.dispatchEvent(event)
      await wait(5)
      return tell.mock.calls.length
    }
    const use = (event: Event) => event.preventDefault()
    expect(await pressed(escape())).toBe(1)
    await wait(1010)
    expect(await pressed(escape({ isComposing: true }))).toBe(0)
    expect(await pressed(escape({ repeat: true }))).toBe(0)
    window.addEventListener('keydown', use)
    expect(await pressed(escape())).toBe(0)
    expect(await pressed(escape())).toBe(1)
    window.removeEventListener('keydown', use)
  })

  it('is, when asked, that a frame inside it has the keyboard', () => {
    const ask = (what = 'inner') => {
      tell.mockClear()
      port.onmessage!(new MessageEvent('message', { data: what }))
      return tell.mock.calls.map(([report]) => report)
    }
    expect(ask()).toEqual([])
    windowHas.mockReturnValue(true)
    expect(ask()).toEqual(['inner'])
    window.dispatchEvent(new FocusEvent('focus'))
    expect(ask()).toEqual([])
    window.dispatchEvent(new FocusEvent('blur'))
    windowHas.mockReturnValue(false)
    expect(ask()).toEqual([])
    expect(ask('here')).toEqual(['here'])
  })

  it('is that its page is going', () => {
    expect(told(new Event('pagehide'))).toEqual(['gone'])
  })

  it('is as the browser says it, whatever app code makes of its events', () => {
    vi.spyOn(KeyboardEvent.prototype, 'key', 'get').mockReturnValue('Tab')
    vi.spyOn(PointerEvent.prototype, 'pointerType', 'get').mockReturnValue('mouse')
    expect(told(new KeyboardEvent('keydown', { key: 'a' }), new FocusEvent('blur'))).toEqual(['left'])
    expect(told(pointer('pointerdown'), pointer('pointercancel'))).toEqual([])
  })
})
