import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, within } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it } from 'vitest'
import { EDGE_FADE_PX, useScrollEdgeFade } from '../use-scroll-edge-fade'

/* A strip fades at an end only where content runs past it, and by no more than the content hidden there, so the first
 * tab at the start of the scroll and the last at its end are whole and unfaded. jsdom has no layout: the strip's
 * geometry is set by hand. */

function Strip() {
  const ref = useRef<HTMLDivElement>(null)
  useScrollEdgeFade(ref)
  return <div ref={ref} data-testid="strip" className="scroll-edge-fade" />
}

function mount(geometry: { scrollWidth: number; clientWidth: number; scrollLeft?: number }) {
  const utils = render(<Strip />)
  const strip = within(utils.container).getByTestId('strip')
  for (const [key, value] of Object.entries({ scrollLeft: 0, ...geometry })) Object.defineProperty(strip, key, { value, configurable: true, writable: true })
  const scrollTo = (left: number) => { act(() => { (strip as unknown as { scrollLeft: number }).scrollLeft = left; fireEvent.scroll(strip) }) }
  scrollTo(geometry.scrollLeft ?? 0)
  return { ...utils, strip, scrollTo }
}

const faded = (strip: HTMLElement) => [strip.hasAttribute('data-fade-start'), strip.hasAttribute('data-fade-end')]

describe('useScrollEdgeFade', () => {
  it('fades the end alone at the start of the scroll, so the first tab is clear', () => {
    const { strip } = mount({ scrollWidth: 1000, clientWidth: 400 })
    expect(faded(strip)).toEqual([false, true])
    expect(strip.style.getPropertyValue('--edge-fade-start')).toBe('0px')
    expect(strip.style.getPropertyValue('--edge-fade-end')).toBe(`${EDGE_FADE_PX}px`)
  })

  it('fades the start alone at the end of the scroll, so the last tab is clear', () => {
    const { strip } = mount({ scrollWidth: 1000, clientWidth: 400, scrollLeft: 600 })
    expect(faded(strip)).toEqual([true, false])
    expect(strip.style.getPropertyValue('--edge-fade-end')).toBe('0px')
  })

  it('fades both ends in between', () => {
    const { strip } = mount({ scrollWidth: 1000, clientWidth: 400, scrollLeft: 250 })
    expect(faded(strip)).toEqual([true, true])
  })

  it('fades only as far as content is hidden past an end', () => {
    const { strip, scrollTo } = mount({ scrollWidth: 1000, clientWidth: 400 })
    scrollTo(10)
    expect(strip.style.getPropertyValue('--edge-fade-start')).toBe('10px')
    scrollTo(595)
    expect(strip.style.getPropertyValue('--edge-fade-end')).toBe('5px')
  })

  it('does not fade a strip whose tabs all fit, nor on a sub-pixel overhang', () => {
    expect(faded(mount({ scrollWidth: 400, clientWidth: 400 }).strip)).toEqual([false, false])
    expect(faded(mount({ scrollWidth: 400.4, clientWidth: 400 }).strip)).toEqual([false, false])
  })

  // jsdom cannot scroll, so the stylesheet is what keeps a tab scrolled into view out of the fade: the scroll padding
  // must be as wide as the widest fade, or `scrollIntoView({ inline: 'nearest' })` leaves the tab flush against an edge
  // where the mask is clear.
  it('keeps scrolled-into-view tabs clear of the fade with scroll padding as wide as the fade', () => {
    const css = readFileSync(path.join(__dirname, '../../routes/globals.css'), 'utf8')
    const rule = css.match(/\.scroll-edge-fade \{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toContain(`scroll-padding-inline: ${EDGE_FADE_PX}px`)
  })
})
