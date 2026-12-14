import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MobileSessionTabs } from '../mobile-session-tabs'

const tabs = [
  { id: 'a', title: 'Alpha' },
  { id: 'b', title: 'Beta' },
  { id: 'c', title: 'A very long conversation title that must truncate rather than push the strip wider' },
]

describe('MobileSessionTabs', () => {
  it('labels every tab and marks only the active one selected', () => {
    render(<MobileSessionTabs tabs={tabs} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getByRole('navigation', { name: 'Open tabs' })).toBeTruthy()
    const all = screen.getAllByRole('tab')
    expect(all.map((tab) => tab.querySelector('[data-pane-tab-title]')?.textContent)).toEqual(tabs.map((tab) => tab.title))
    expect(all.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])
  })

  it('switches on tap', () => {
    const onSelect = vi.fn()
    render(<MobileSessionTabs tabs={tabs} activeId="a" onSelect={onSelect} onClose={vi.fn()} />)

    fireEvent.click(screen.getByRole('tab', { name: 'Beta' }))
    expect(onSelect).toHaveBeenCalledWith('b')
  })

  it('offers close on the active tab only, and closes that tab', () => {
    const onClose = vi.fn()
    render(<MobileSessionTabs tabs={tabs} activeId="b" onSelect={vi.fn()} onClose={onClose} />)

    expect(screen.getAllByRole('button', { name: /^Close / })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Close Beta' }))
    expect(onClose).toHaveBeenCalledWith('b')
  })

  it('holds nothing but tabs in its list: the front tab\'s touch close is hidden from assistive tech, and a named close follows the list', () => {
    const onClose = vi.fn()
    render(<MobileSessionTabs tabs={tabs} activeId="b" onSelect={vi.fn()} onClose={onClose} />)
    const tablist = screen.getByRole('tablist')
    expect(within(tablist).queryAllByRole('button')).toHaveLength(0)
    const touch = tablist.querySelector<HTMLButtonElement>('[data-mobile-session-tab-close="b"]')!
    expect(touch.getAttribute('aria-hidden')).toBe('true')
    expect(touch.tabIndex).toBe(-1)
    const named = screen.getByRole('button', { name: 'Close Beta' })
    expect(tablist.contains(named)).toBe(false)
    // jsdom cannot measure it: not-sr-only resets the size to auto, so the keyboard's reveal has to restore the
    // touch close's 44px square after it, or it shows as a 12px sliver.
    const classes = named.className.split(' ')
    expect(classes.indexOf('focus-visible:size-11')).toBeGreaterThan(classes.indexOf('focus-visible:not-sr-only'))
    fireEvent.click(touch)
    expect(onClose).toHaveBeenCalledWith('b')
  })

  it('draws a chat running, failed and unread as the desktop strip does, says each in its name, and has no updated dot', () => {
    const quiet = { activity: null, queued: 0, unread: 0 }
    const states = [
      { id: 'a', title: 'Alpha', state: { ...quiet, activity: 'running' as const } },
      { id: 'b', title: 'Beta', state: { ...quiet, activity: 'failed' as const } },
      { id: 'c', title: 'Gamma', state: { ...quiet, unread: 3 } },
    ]
    const { container } = render(<MobileSessionTabs tabs={states} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)
    const cell = (id: string) => container.querySelector(`[data-mobile-session-tab="${id}"]`)!

    expect(cell('a').querySelector('[data-tab-run-ring]')).not.toBeNull()
    expect(cell('b').querySelector('[data-tab-state="failed"]')).not.toBeNull()
    expect(cell('c').querySelector('[data-tab-state="unread"]')!.textContent).toBe('3')
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual(['Alpha, running', 'Beta, failed', 'Gamma, 3 unread'])
    expect(container.querySelector('[data-mobile-session-tab-moved]')).toBeNull()
  })

  it('brings the active tab back into view when titles arrive and widen the tabs', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      const placeholder = tabs.map((tab) => ({ ...tab, title: 'Chat' }))
      const { rerender } = render(<MobileSessionTabs tabs={placeholder} activeId="c" onSelect={vi.fn()} onClose={vi.fn()} />)
      scrollIntoView.mockClear()
      rerender(<MobileSessionTabs tabs={tabs} activeId="c" onSelect={vi.fn()} onClose={vi.fn()} />)
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(document.querySelector('[data-mobile-session-tab-cell="c"]'))
    } finally {
      // @ts-expect-error jsdom does not implement it; restore that
      delete Element.prototype.scrollIntoView
    }
  })

  it('brings the active tab into view when the focus moves', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      const { rerender } = render(<MobileSessionTabs tabs={tabs} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)
      scrollIntoView.mockClear()
      rerender(<MobileSessionTabs tabs={tabs} activeId="c" onSelect={vi.fn()} onClose={vi.fn()} />)
      expect(scrollIntoView).toHaveBeenCalledTimes(1)
      expect(scrollIntoView.mock.contexts[0]).toBe(document.querySelector('[data-mobile-session-tab-cell="c"]'))
    } finally {
      // @ts-expect-error jsdom does not implement it; restore that
      delete Element.prototype.scrollIntoView
    }
  })

  it('draws every kind with the pane strip\'s label: a page is its glyph alone until it is in front', () => {
    const mixed = [
      { id: 'a', title: 'Alpha' },
      { id: 'todos:', kind: 'todos' as const, title: 'Todos' },
      { id: 'app:settings', kind: 'app' as const, title: 'Settings' },
    ]
    const { container, rerender } = render(<MobileSessionTabs tabs={mixed} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)
    const settings = () => container.querySelector('[data-mobile-session-tab="app:settings"]')!
    expect(settings().getAttribute('data-mobile-session-tab-kind')).toBe('app')
    expect(settings().querySelector('[data-pane-tab-title]')!.className).toContain('sr-only')
    expect(screen.getByRole('tab', { name: 'Settings' })).toBe(settings())
    expect(container.querySelector('[data-mobile-session-tab="todos:"] [data-pane-tab-title]')!.textContent).toBe('Todos')

    rerender(<MobileSessionTabs tabs={mixed} activeId="app:settings" onSelect={vi.fn()} onClose={vi.fn()} />)
    expect(settings().querySelector('[data-pane-tab-title]')!.className).not.toContain('sr-only')
    expect(screen.getByRole('button', { name: 'Close Settings' })).toBeTruthy()
  })

  it('keeps every target 44px tall', () => {
    const { container } = render(<MobileSessionTabs tabs={tabs} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)
    for (const tab of container.querySelectorAll('[data-mobile-session-tab]')) expect(tab.className).toContain('h-11')
    expect(container.querySelector('[data-mobile-session-tab-close]')!.className).toContain('size-11')
  })

  it('fades an end of the strip only where tabs run past it', () => {
    render(<MobileSessionTabs tabs={tabs} activeId="a" onSelect={vi.fn()} onClose={vi.fn()} />)
    const list = screen.getByRole('tablist')
    Object.defineProperty(list, 'scrollWidth', { value: 900, configurable: true })
    Object.defineProperty(list, 'clientWidth', { value: 300, configurable: true })
    fireEvent.scroll(list)
    expect([list.hasAttribute('data-fade-start'), list.hasAttribute('data-fade-end')]).toEqual([false, true])
    Object.defineProperty(list, 'scrollLeft', { value: 600, configurable: true })
    fireEvent.scroll(list)
    expect([list.hasAttribute('data-fade-start'), list.hasAttribute('data-fade-end')]).toEqual([true, false])
  })
})
