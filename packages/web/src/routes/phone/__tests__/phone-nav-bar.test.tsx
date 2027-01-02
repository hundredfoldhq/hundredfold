import { render, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhoneScreenContext, type PhoneScreen } from '@/components/phone-stack/phone-screen'
import { PhoneNavBar } from '../phone-nav-bar'

// The bar centres its title on the HEADER, not on the gap between the controls, by locking both side tracks to the
// width of the wider cluster. jsdom does no layout, so the pixels are checked in the browser; what is assertable here
// is the rule that produces them: feed the two clusters different widths and read back the grid template.

const ACTIONS_WIDTH = 72
const BARE_BACK_WIDTH = 36
const LABELLED_BACK_WIDTH = 132

/** Stands in for layout: the back control reports `backWidth`, the actions cluster its own, everything else zero. */
function stubClusterWidths(backWidth: number) {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.matches('button[aria-label^="Back to"]')) return backWidth
      return this.querySelector(':scope > button[aria-label="New chat"]') ? ACTIONS_WIDTH : 0
    },
  })
  return () => Object.defineProperty(HTMLElement.prototype, 'offsetWidth', original)
}

const restores: Array<() => void> = []
const realMatchMedia = window.matchMedia
afterEach(() => {
  while (restores.length) restores.pop()!()
  Object.defineProperty(window, 'matchMedia', { value: realMatchMedia, writable: true, configurable: true })
})

const screen = (depth: number, backLabel: string): PhoneScreen => ({ top: true, depth, back: vi.fn(), backLabel, gone: vi.fn() })

function bar({ title = 'Standup', subtitle, depth = 1, backLabel = 'Chats' }: { title?: string; subtitle?: string; depth?: number; backLabel?: string } = {}) {
  return (
    <MemoryRouter>
      <PhoneScreenContext.Provider value={screen(depth, backLabel)}>
        <PhoneNavBar title={title} subtitle={subtitle} />
      </PhoneScreenContext.Provider>
    </MemoryRouter>
  )
}

const row = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-phone-header]')!.firstElementChild as HTMLElement

function sideTracks(container: HTMLElement): [string, string] {
  const template = row(container).style.gridTemplateColumns
  // Each side is the measured width unless a narrow desktop window's cutout says otherwise (--nav-side-track).
  const tracks = template.match(/^var\(--nav-side-track,\s*(\S+)\)\s+minmax\(0,\s*1fr\)\s+var\(--nav-side-track,\s*(\S+)\)$/)
  if (!tracks) throw new Error(`nav bar is not a centred 3-track grid: "${template}"`)
  return [tracks[1]!, tracks[2]!]
}

describe('the phone screen header', () => {
  it('reserves the actions cluster width on both sides of a bare chevron back', () => {
    restores.push(stubClusterWidths(BARE_BACK_WIDTH))
    const { container } = render(bar())
    expect(sideTracks(container)).toEqual([`${ACTIONS_WIDTH}px`, `${ACTIONS_WIDTH}px`])
    expect(within(container).getByRole('button', { name: 'Back to chats' }).textContent).toBe('')
  })

  it('names anything else it goes back to, and reserves that width on both sides', () => {
    restores.push(stubClusterWidths(LABELLED_BACK_WIDTH))
    const { container } = render(bar({ title: 'Quarterly infrastructure migration planning and rollout review', backLabel: 'Growth planning thread' }))
    expect(sideTracks(container)).toEqual([`${LABELLED_BACK_WIDTH}px`, `${LABELLED_BACK_WIDTH}px`])
    const back = within(container).getByRole('button', { name: 'Back to Growth planning thread' })
    expect(back.className).toContain('max-w-[34vw]')
  })

  it('has no back control on the bottom screen', () => {
    const { container } = render(bar({ depth: 0 }))
    expect(within(container).queryByRole('button', { name: /^Back/ })).toBeNull()
    expect(row(container).children).toHaveLength(3)
  })

  it('pins each cluster to its outer edge so the tracks stay content-measurable', () => {
    const { container } = render(bar())
    const [back, title, actions] = Array.from(row(container).children) as HTMLElement[]
    expect(back!.className).toContain('justify-self-start')
    expect(actions!.className).toContain('justify-self-end')
    expect(title!.textContent).toBe('Standup')
    expect(title!.className).toContain('min-w-0')
    const text = title!.firstElementChild as HTMLElement
    expect(text.className).toContain('truncate')
    expect(text.className).toContain('text-center')
  })

  it('shows who the chat runs as under the title, and nothing without one', () => {
    const { container, rerender } = render(bar({ subtitle: 'A Lead' }))
    expect(container.querySelector('[data-chat-mobile-employee]')?.textContent).toBe('A Lead')
    rerender(bar())
    expect(container.querySelector('[data-chat-mobile-employee]')).toBeNull()
  })
})

describe('the title\'s entrance', () => {
  const entering = (container: HTMLElement) => [...container.querySelectorAll('[data-title-enter]')].map((title) => title.textContent)

  it('leaves the title a header opens with, and a rerender that changes nothing, unmarked', () => {
    const { container, rerender } = render(bar({ title: 'Release plan' }))
    rerender(bar({ title: 'Release plan' }))
    expect(entering(container)).toEqual([])
  })

  it('marks the title when it changes under the reader, and not again on a remount', () => {
    const first = render(bar({ title: 'Release plan' }))
    first.rerender(bar({ title: 'Weekly digest' }))
    expect(entering(first.container)).toEqual(['Weekly digest'])
    first.unmount()
    expect(entering(render(bar({ title: 'Weekly digest' })).container)).toEqual([])
  })

  it('marks nothing under reduced motion', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true, configurable: true,
      value: (media: string) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }),
    })
    const { container, rerender } = render(bar({ title: 'Release plan' }))
    rerender(bar({ title: 'Weekly digest' }))
    expect(entering(container)).toEqual([])
  })
})
