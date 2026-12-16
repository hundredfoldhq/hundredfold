import "@/test/preload-menus"
import { cellOf, tabButton } from './pane-tab-cell'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PaneTabStrip, type PaneTabItem, type PaneTabStripProps } from '../pane-tab-strip'

const TABS: PaneTabItem[] = [
  { id: 'p1', title: 'Pinned one', employee: 'op', pinned: true, closable: false },
  { id: 'p2', title: 'Pinned two', kind: 'todos', pinned: true, closable: false },
  { id: 'a', title: 'Alpha', employee: 'op' },
  { id: 'b', title: 'Beta', employee: 'op' },
]

const classesOf = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/)

function setup(props: Partial<PaneTabStripProps> = {}) {
  const handlers = {
    onActivate: vi.fn(), onClose: vi.fn(), onReorder: vi.fn(), onMoveIn: vi.fn(), onDropSession: vi.fn(), onKeep: vi.fn(), onPin: vi.fn(), onUnpin: vi.fn(),
  }
  const utils = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="a" {...handlers} {...props} />)
  const tab = (id: string) => utils.container.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!
  return { ...utils, ...handlers, tab }
}

describe('a strip with pinned tabs', () => {
  it('gives a pinned tab the same width as the rest, marks it with the pin, and puts one divider after the last of them', () => {
    const { tab } = setup()
    expect(cellOf(tab('p1')).dataset.pinned).toBe('true')
    for (const id of ['p1', 'p2', 'a']) {
      expect(cellOf(tab(id)).className).toContain('min-w-[96px]')
      expect(cellOf(tab(id)).className).toContain('max-w-[200px]')
    }
    expect(cellOf(tab('p1')).className).not.toContain('max-w-[120px]')
    expect(tab('p1').querySelector('[data-tab-pin-mark]')).toBeTruthy()
    expect(cellOf(tab('a')).dataset.pinned).toBeUndefined()
    expect(tab('a').querySelector('[data-tab-pin-mark]')).toBeNull()
    expect([...document.querySelectorAll('[data-pinned-end]')].map((node) => (node as HTMLElement).dataset.paneTabCell)).toEqual(['p2'])
  })

  it('draws no divider when every tab is pinned', () => {
    setup({ tabs: TABS.slice(0, 2) })
    expect(document.querySelector('[data-pinned-end]')).toBeNull()
  })

  it('has no close button on a pinned tab, and puts its X unpin button over the pin mark, in its place', () => {
    const { tab, onUnpin, onClose } = setup()
    expect(cellOf(tab('p1')).querySelector('[aria-label^="Close tab"]')).toBeNull()
    expect(cellOf(tab('a')).querySelector('[aria-label="Close tab Alpha"]')).not.toBeNull()
    const unpin = tabButton('Unpin tab Pinned one')
    expect(unpin.querySelector('svg')?.getAttribute('data-icon')).toBe('X')
    expect(unpin.title).toBe('Unpin tab Pinned one')
    expect(tab('p1').contains(unpin)).toBe(false)
    const pinMark = tab('p1').querySelector('[data-tab-pin-mark]')!
    expect(pinMark.querySelector('svg')?.getAttribute('data-icon')).toBe('Pin')
    expect(pinMark.compareDocumentPosition(tab('p1').querySelector('[data-pane-tab-title]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The X lies over the face's pin mark: after a chat's emoji disc (px-2 + size-5 + gap-1.5), or at the right
    // end of a kind tab where its mark follows the title (px-2 from the cell's right edge).
    expect(unpin.className).toContain('absolute')
    expect(classesOf(unpin)).toContain('left-[2.125rem]')
    expect(classesOf(cellOf(tab('p2')).querySelector('[data-pane-tab-unpin]')!)).toContain('right-[0.5rem]')
    expect(cellOf(tab('p1')).querySelectorAll('[data-pane-tab-unpin]')).toHaveLength(1)
    fireEvent.click(unpin)
    expect(onUnpin).toHaveBeenCalledWith('p1')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('offers a pin-glyph button beside the close button of an unpinned tab only', () => {
    const { tab, onPin, onActivate } = setup()
    expect(tab('p1').querySelector('[aria-label^="Pin tab"]')).toBeNull()
    const pin = tabButton('Pin tab Beta')
    expect(pin.querySelector('svg')?.getAttribute('data-icon')).toBe('Pin')
    expect(pin.title).toBe('Pin tab Beta')
    fireEvent.click(pin)
    expect(onPin).toHaveBeenCalledWith('b')
    expect(onActivate).not.toHaveBeenCalled()
  })

  it('hides the pin and unpin glyphs and emoji on a mouse until hover or focus, and swaps the pin for the X in place', () => {
    const { tab } = setup()
    const hidden = ['hoverable:w-0', 'hoverable:opacity-0', 'hoverable:group-hover/pane-tab:w-4', 'hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:w-4']
    const pin = cellOf(tab('a')).querySelector('[data-pane-tab-pin]')!
    for (const cls of hidden) expect(pin.className).toContain(cls)
    // Collapsed state is only under the hoverable variant: with no hover (touch) none of it applies.
    expect(pin.className.split(' ').filter((cls) => cls.startsWith('w-0') || cls === 'opacity-0')).toEqual([])

    // On a mouse the pin mark shows at rest, and it and the X swap on hover or keyboard focus; on touch the X
    // shows in the mark's place from the start.
    const pinGlyph = tab('p1').querySelector('[data-tab-pin-mark] svg')!
    for (const cls of ['hidden', 'hoverable:grid', 'hoverable:group-hover/pane-tab:hidden', 'hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:hidden']) {
      expect(classesOf(pinGlyph)).toContain(cls)
    }
    const unpin = cellOf(tab('p1')).querySelector('[data-pane-tab-unpin]')!
    for (const cls of ['hoverable:invisible', 'hoverable:group-hover/pane-tab:visible', 'hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:visible']) {
      expect(classesOf(unpin)).toContain(cls)
    }
    expect(classesOf(unpin).filter((cls) => cls === 'invisible' || cls.startsWith('hoverable:w-0'))).toEqual([])

    const emoji = tab('p1').querySelector('[data-pane-tab-emoji]')!
    expect(emoji.className).toContain('hoverable:max-w-0')
    expect(emoji.className).toContain('hoverable:group-hover/pane-tab:max-w-5')
    // Its title stays whole, and its name says it is pinned.
    expect(tab('p1').querySelector('[data-pane-tab-title]')?.firstChild?.textContent).toBe('Pinned one')
    expect(screen.getByRole('tab', { name: 'Pinned one, pinned' })).toBe(tab('p1'))
  })

  it('does nothing for Delete, Backspace or a middle-click on a pinned tab', () => {
    const { tab, onClose } = setup()
    fireEvent.keyDown(tab('p1'), { key: 'Delete' })
    fireEvent.keyDown(tab('p1'), { key: 'Backspace' })
    fireEvent.mouseDown(tab('p1'), { button: 1 })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(tab('a'), { key: 'Delete' })
    expect(onClose).toHaveBeenCalledWith('a')
  })

  it('opens a menu on right-click: Pin tab and Close tab for an unpinned tab', async () => {
    const { tab, onPin, onClose } = setup()
    fireEvent.contextMenu(tab('a'), { clientX: 10, clientY: 10 })
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Pin tab', 'Close tab'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin tab' }))
    expect(onPin).toHaveBeenCalledWith('a')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('offers Unpin tab and no Close tab for a pinned tab', async () => {
    const { tab, onUnpin } = setup()
    fireEvent.contextMenu(tab('p1'), { clientX: 10, clientY: 10 })
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Unpin tab'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unpin tab' }))
    expect(onUnpin).toHaveBeenCalledWith('p1')
  })

  it('closes a tab from its menu, and leaves Close tab out for a tab that cannot be closed', async () => {
    const { tab, onClose } = setup({ tabs: [...TABS.slice(0, 3), { id: 'b', title: 'Beta', closable: false }] })
    fireEvent.contextMenu(tab('a'), { clientX: 10, clientY: 10 })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Close tab' }))
    expect(onClose).toHaveBeenCalledWith('a')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(tab('b'), { clientX: 10, clientY: 10 })
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual(['Pin tab'])
  })

  it.each([['Shift+F10', '{Shift>}{F10}{/Shift}'], ['the Menu key', '{ContextMenu}']])('opens the menu from %s on the focused tab', async (_name, keys) => {
    const { tab } = setup()
    tab('a').focus()
    await userEvent.keyboard(keys)
    expect(await screen.findByRole('menuitem', { name: 'Pin tab' })).toBeTruthy()
  })

  it('shows the tooltip a tab carries, else its title', () => {
    const { tab } = setup({ tabs: [{ id: 'a', title: 'Alpha', tooltip: 'Alpha — Operator' }, { id: 'b', title: 'Beta' }] })
    expect(tab('a').title).toBe('Alpha — Operator')
    expect(tab('b').title).toBe('Beta')
  })

  it('offers no pin controls or menu without the pin callbacks, and a pinned tab keeps its plain pin mark', () => {
    const { tab } = setup({ onPin: undefined, onUnpin: undefined })
    expect(tab('a').querySelector('[data-pane-tab-pin]')).toBeNull()
    expect(tab('p1').querySelector('[data-pane-tab-unpin]')).toBeNull()
    expect(classesOf(tab('p1').querySelector('[data-tab-pin-mark] svg')!)).not.toContain('hidden')
    fireEvent.contextMenu(tab('a'), { clientX: 10, clientY: 10 })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
