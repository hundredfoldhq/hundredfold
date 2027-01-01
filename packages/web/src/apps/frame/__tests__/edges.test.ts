import { afterEach, describe, expect, it } from 'vitest'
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
