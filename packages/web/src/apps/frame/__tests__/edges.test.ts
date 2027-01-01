import { afterEach, describe, expect, it, vi } from 'vitest'
import { edgesOf } from '../edges'

const frame = () => document.body.appendChild(document.createElement('iframe'))
const stops = () => [...document.body.children].map((element) => (element.tagName === 'IFRAME' ? 'frame' : (element as HTMLElement).tabIndex))

afterEach(() => document.body.replaceChildren())

describe('the stops for Tab at the edges of an app', () => {
  it('are there only once they are needed, one on each side, by the name of the app', () => {
    const edges = edgesOf(frame(), 'Meal prep')
    edges.stops(false)
    expect(stops()).toEqual(['frame'])
    edges.stops(true)
    expect(stops()).toEqual([0, 'frame', 0])
    expect(document.querySelectorAll('[role="group"][aria-label="Meal prep"]')).toHaveLength(2)
  })

  it('are no stops afterwards, and the one that has the focus keeps it', () => {
    const edges = edgesOf(frame(), 'Meal prep')
    edges.stops(true)
    const last = document.body.lastElementChild as HTMLElement
    last.focus()
    edges.stops(false)
    expect(stops()).toEqual([-1, 'frame', -1])
    expect(document.activeElement).toBe(last)
  })

  it('have a shortcut pressed there go to the dashboard, no key to what hears keys on the page, and Tab to the browser', () => {
    edgesOf(frame(), 'Meal prep').stops(true)
    const onPage = vi.fn()
    const atWindow = vi.fn((event: KeyboardEvent) => event.key === 'k' && event.ctrlKey && event.preventDefault())
    document.addEventListener('keydown', onPage)
    window.addEventListener('keydown', atWindow)
    const press = (key: string, ctrlKey = false) => {
      atWindow.mockClear()
      const event = new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true })
      document.body.lastElementChild!.dispatchEvent(event)
      return [atWindow.mock.calls.length, event.defaultPrevented]
    }
    expect([press('k', true), press('Tab', true), press('Backspace'), press('Tab')]).toEqual([[1, true], [1, false], [0, false], [0, false]])
    expect(onPage).not.toHaveBeenCalled()
    document.removeEventListener('keydown', onPage)
    window.removeEventListener('keydown', atWindow)
  })

  it('go with the frame', () => {
    const element = frame()
    const edges = edgesOf(element, 'Meal prep')
    edges.stops(true)
    edges.remove()
    expect(stops()).toEqual(['frame'])
    element.remove()
    edges.stops(true)
    expect(stops()).toEqual([])
  })
})
