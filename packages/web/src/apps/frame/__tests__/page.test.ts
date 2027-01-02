import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showAssets } from '../runtime/assets'
import type { FrameLink } from '../runtime/link'
import { followFocus, joinDashboard } from '../runtime/page'
import type { FromFrame } from '../protocol'

const sent: FromFrame[] = []
const link = { send: (message: FromFrame) => void sent.push(message) } as unknown as FrameLink
const click = HTMLAnchorElement.prototype.click
joinDashboard(link, () => '/apps/meal-prep/recipes', () => ({ strokes: [{ key: 'k', modifiers: ['meta'] }, { key: 'F1' }], platform: 'linux' }))

function clicked(attributes: Record<string, string>, inThePage = true): FromFrame[] {
  const anchor = document.createElement('a')
  for (const [name, value] of Object.entries(attributes)) anchor.setAttribute(name, value)
  if (inThePage) document.body.appendChild(anchor)
  sent.length = 0
  anchor.click()
  return [...sent]
}

beforeEach(() => document.body.replaceChildren())
afterAll(() => {
  HTMLAnchorElement.prototype.click = click
})
afterEach(() => vi.restoreAllMocks())

describe('a key in a frame', () => {
  /** What the dashboard is sent for it, and whether the browser does nothing of its own with it. */
  const pressed = (key: string, more: KeyboardEventInit = {}) => {
    sent.length = 0
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
    document.body.dispatchEvent(event)
    return [sent.length, event.defaultPrevented]
  }

  it('goes to the dashboard when it is the dashboard’s, and only then', () => {
    expect(pressed('k', { ctrlKey: true })).toEqual([1, true])
    expect(sent).toEqual([{ type: 'key', key: 'k', code: '', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false }])
    expect(pressed('F1')).toEqual([1, true])
    for (const [key, more] of [['p', { ctrlKey: true }], ['c', { ctrlKey: true }], ['k', {}], ['k', { ctrlKey: true, shiftKey: true }]] as const) expect(pressed(key, more), key).toEqual([0, false])
  })

  it('stays the app’s when it has used it', () => {
    const use = (event: Event) => event.preventDefault()
    document.body.addEventListener('keydown', use)
    expect(pressed('k', { ctrlKey: true })).toEqual([0, true])
    document.body.removeEventListener('keydown', use)
  })
})

describe('a link in a frame', () => {
  it('asks the dashboard to move or to open, reading a relative one as a browser would', () => {
    expect(clicked({ href: '/todos' })).toEqual([{ type: 'navigate', path: '/todos' }])
    expect(clicked({ href: 'settings?tab=2#x' })).toEqual([{ type: 'navigate', path: '/apps/meal-prep/settings?tab=2#x' }])
    expect(clicked({ href: 'https://example.com/' })).toEqual([{ type: 'open', url: 'https://example.com/' }])
    expect(clicked({ href: '//example.com/' })).toEqual([{ type: 'open', url: 'https://example.com/' }])
  })

  it.each<Record<string, string>>([{ href: 'blob:x', download: 'a.csv' }, { href: 'data:text/csv,a' }, { href: 'mailto:a@example.com' }, { href: 'tel:100' }])('says so for %j, which a frame can’t do', (attributes) => {
    const what = attributes.href!.startsWith('blob') || attributes.href!.startsWith('data') ? 'save' : 'open'
    expect(clicked(attributes)).toEqual([expect.objectContaining({ type: 'cannot', what })])
  })

  it('says so for a file saved by clicking a link that is in no page', () => {
    expect(clicked({ href: 'blob:x', download: 'a.csv' }, false)).toEqual([expect.objectContaining({ type: 'cannot', what: 'save' })])
  })

  it('does nothing for a script link', () => {
    expect(clicked({ href: 'javascript:void(0)' })).toEqual([])
  })

})

describe('a press in a frame', () => {
  it('has no mouse events when its pointerdown was prevented, as in a browser', () => {
    const button = document.body.appendChild(document.createElement('button'))
    const heard = vi.fn()
    for (const type of ['mousedown', 'mouseup']) button.addEventListener(type, heard)
    const press = () => {
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' }))
      return ['mousedown', 'mouseup'].map((type) => button.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })))
    }
    expect(press()).toEqual([true, true])
    expect(heard).toHaveBeenCalledTimes(2)
    button.addEventListener('pointerdown', (event) => event.preventDefault())
    expect(press()).toEqual([false, false])
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('the focus the dashboard gives back', () => {
  it('goes to what had it, unless that is gone or the app has moved it', () => {
    const refocus = followFocus()
    const [field, other] = [document.createElement('input'), document.createElement('input')]
    document.body.append(field, other)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    field.focus()
    field.blur()
    window.dispatchEvent(new FocusEvent('blur'))
    vi.runAllTimers()
    refocus()
    expect(document.activeElement).toBe(field)
    field.blur()
    vi.runAllTimers()
    refocus()
    expect(document.activeElement).toBe(document.body)
    vi.useRealTimers()
    other.focus()
    refocus()
    expect(document.activeElement).toBe(other)
    other.remove()
    refocus()
    expect(document.activeElement).toBe(document.body)
  })

  it('goes to what lost it by the dashboard’s doing, and not to what the person left before that', () => {
    const refocus = followFocus()
    const field = document.body.appendChild(document.createElement('input'))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const lose = () => {
      field.focus()
      field.blur()
      vi.advanceTimersByTime(50)
    }
    lose()
    refocus(Date.now())
    expect(document.activeElement).toBe(document.body)
    const since = Date.now()
    lose()
    refocus(since)
    expect(document.activeElement).toBe(field)
    vi.useRealTimers()
  })

  it('goes to the frame in here that had it, which is given it anew', () => {
    const refocus = followFocus()
    const inside = document.body.appendChild(document.createElement('iframe'))
    inside.focus()
    const given = vi.spyOn(inside, 'focus')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    window.dispatchEvent(new FocusEvent('blur'))
    vi.runAllTimers()
    vi.useRealTimers()
    refocus()
    expect(given).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(inside)
  })
})

describe('an app’s asset in a frame', () => {
  it('is read by the dashboard and shown from a copy, once for each file', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:copy')
    const request = vi.fn(async () => new Blob(['x']))
    const stop = showAssets({ request }, 'meal-prep')
    for (const src of ['/api/apps/meal-prep/assets/a.png', '/api/apps/meal-prep/assets/a.png', '/api/apps/other/assets/a.png']) {
      document.body.appendChild(document.createElement('img')).setAttribute('src', src)
    }
    await vi.waitFor(() => expect([...document.images].map((image) => image.getAttribute('src'))).toEqual(['blob:copy', 'blob:copy', '/api/apps/other/assets/a.png']))
    expect(request.mock.calls).toEqual([[{ type: 'asset', path: 'a.png' }]])
    stop()
  })
})
