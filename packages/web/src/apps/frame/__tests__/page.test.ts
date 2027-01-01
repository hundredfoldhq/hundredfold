import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { showAssets } from '../runtime/assets'
import type { FrameLink } from '../runtime/link'
import { followFocus, joinDashboard } from '../runtime/page'
import { pressReader } from '../runtime/presses'
import type { FromFrame } from '../protocol'

const sent: FromFrame[] = []
const link = { send: (message: FromFrame) => void sent.push(message) } as unknown as FrameLink
const click = HTMLAnchorElement.prototype.click
joinDashboard(link, () => '/apps/meal-prep/recipes')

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

describe('a link in a frame', () => {
  it('asks the dashboard to move or to open, reading a relative one as a browser would', () => {
    expect(clicked({ href: '/todos' })).toEqual([{ type: 'navigate', path: '/todos' }])
    expect(clicked({ href: 'settings?tab=2#x' })).toEqual([{ type: 'navigate', path: '/apps/meal-prep/settings?tab=2#x' }])
    expect(clicked({ href: 'https://example.com/' })).toEqual([{ type: 'open', url: 'https://example.com/' }])
    expect(clicked({ href: '//example.com/' })).toEqual([{ type: 'open', url: 'https://example.com/' }])
  })

  it.each<Record<string, string>>([{ href: 'blob:x', download: 'a.csv' }, { href: 'data:text/csv,a' }, { href: 'mailto:a@example.com' }, { href: 'tel:100' }])('says so for %j, which an installed app can’t do', (attributes) => {
    expect(clicked(attributes)).toEqual([expect.objectContaining({ type: 'notify' })])
  })

  it('says so for a file saved by clicking a link that is in no page', () => {
    expect(clicked({ href: 'blob:x', download: 'a.csv' }, false)).toEqual([expect.objectContaining({ type: 'notify' })])
  })

  it('does nothing for a script link', () => {
    expect(clicked({ href: 'javascript:void(0)' })).toEqual([])
  })

})

describe('a press in a frame', () => {
  it('is told of as a mouse goes down, and as a touch is lifted or held for a menu, but not as one scrolls', () => {
    const told = vi.fn()
    const read = pressReader(told)
    const heard = (type: string, pointerType = 'mouse', isTrusted = true) => {
      told.mockClear()
      read({ type, pointerType, isTrusted })
      return told.mock.calls.length
    }
    expect([heard('pointerdown'), heard('contextmenu'), heard('pointerup')]).toEqual([1, 0, 0])
    expect([heard('pointerdown', 'touch'), heard('pointerup', 'touch'), heard('pointerup', 'touch')]).toEqual([0, 1, 0])
    expect([heard('pointerdown', 'touch'), heard('contextmenu', 'touch'), heard('pointercancel', 'touch')]).toEqual([0, 1, 0])
    expect([heard('pointerdown', 'touch'), heard('pointercancel', 'touch'), heard('pointerup', 'touch')]).toEqual([0, 0, 0])
    // Only what the browser raised.
    expect([heard('pointerdown', 'mouse', false), heard('pointerdown', 'touch'), heard('pointerup', 'touch', false)]).toEqual([0, 0, 0])
  })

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
    field.focus()
    field.blur()
    refocus()
    expect(document.activeElement).toBe(field)
    other.focus()
    refocus()
    expect(document.activeElement).toBe(other)
    other.remove()
    refocus()
    expect(document.activeElement).toBe(document.body)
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
