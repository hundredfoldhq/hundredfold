import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { CHAT_SESSION_DND_MIME, clearChatSessionDrag } from '../../chat-session-dnd'
import { PANE_TAB_DND_MIME, clearPaneTabDrag, insertionIndexForPointer, reorderTarget } from '../pane-tab-dnd'
import { cellOf, tabButton } from './pane-tab-cell'
import { PaneTabStrip, tabKeyAction, type PaneTabItem, type PaneTabStripProps } from '../pane-tab-strip'

const TABS: PaneTabItem[] = [
  { id: 'a', title: '#1 - Alpha', employee: 'op' },
  { id: 'b', title: 'Beta', employee: 'op', preview: true, state: { activity: 'running', queued: 0, unread: 0 } },
  { id: 'c', title: 'Gamma', employee: 'op' },
]

function fakeDataTransfer(data: Record<string, string> = {}) {
  const store = { ...data }
  return {
    get types() { return Object.keys(store) },
    setData: (type: string, value: string) => { store[type] = value },
    getData: (type: string) => store[type] ?? '',
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
  }
}

/** jsdom has no DragEvent, so fireEvent drops clientX; build the event by hand. */
function dragAt(type: 'dragover' | 'drop', target: Element, dataTransfer: unknown, clientX: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { dataTransfer, clientX })
  act(() => { target.dispatchEvent(event) })
  return event
}

function setup(props: Partial<PaneTabStripProps> = {}) {
  const handlers = {
    onActivate: vi.fn(), onClose: vi.fn(), onReorder: vi.fn(), onMoveIn: vi.fn(), onDropSession: vi.fn(), onKeep: vi.fn(),
  }
  const utils = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="a" {...handlers} {...props} />)
  const tab = (id: string) => utils.container.querySelector<HTMLElement>(`[data-pane-tab-id="${id}"]`)!
  // jsdom has no layout: give each tab's pill a 100px slot so pointer x maps to a slot.
  TABS.forEach((item, i) => {
    const node = utils.container.querySelector<HTMLElement>(`[data-pane-tab-cell="${item.id}"]`)
    if (node) node.getBoundingClientRect = () => ({ left: i * 100, width: 100, right: i * 100 + 100, top: 0, bottom: 30, height: 30, x: i * 100, y: 0, toJSON: () => ({}) })
  })
  return { ...utils, ...handlers, tab, strip: screen.getByTestId('pane-tab-strip') }
}

afterEach(() => { clearPaneTabDrag(); clearChatSessionDrag() })

describe('no motion between tabs (MAR-734)', () => {
  /** Every class that makes a tab, its buttons or its parts ease between states: a close, a reorder or a drop puts the
   *  neighbours in their new place in one frame, and a hover or a new active tab changes them at once. The running
   *  chat's spinner is a status, not a move. */
  it('puts no transition or animation on a tab strip, its tabs or their buttons', () => {
    const tabs: PaneTabItem[] = [
      ...TABS,
      { id: 'd', title: 'Pinned', employee: 'op', pinned: true, state: { activity: null, queued: 0, unread: 2 } },
      { id: 'app:settings', title: 'Settings', kind: 'app' },
    ]
    const { container } = setup({ tabs, onPin: vi.fn(), onUnpin: vi.fn() })
    const moving = [...container.querySelectorAll<HTMLElement>('*')]
      .flatMap((node) => (node.getAttribute('class') ?? '').split(/\s+/).filter((name) => /(^|:)(transition|duration-|ease-|delay-|animate-)/.test(name) && !['animate-spin', 'motion-reduce:animate-none'].includes(name)))
    expect(moving).toEqual([])
  })
})

describe('pure helpers', () => {
  it('maps a pointer to an insertion slot by tab midpoints', () => {
    const rects = [0, 100, 200].map((left) => ({ left, width: 100 }))
    expect(insertionIndexForPointer(rects, 10)).toBe(0)
    expect(insertionIndexForPointer(rects, 60)).toBe(1)
    expect(insertionIndexForPointer(rects, 149)).toBe(1)
    expect(insertionIndexForPointer(rects, 151)).toBe(2)
    expect(insertionIndexForPointer(rects, 999)).toBe(3)
    expect(insertionIndexForPointer([], 5)).toBe(0)
  })

  it('accounts for the dragged tab leaving its own slot', () => {
    expect(reorderTarget(0, 3)).toBe(2)
    expect(reorderTarget(0, 1)).toBe(0)
    expect(reorderTarget(2, 0)).toBe(0)
    expect(reorderTarget(1, 1)).toBe(1)
  })

  it('translates keys into tab actions', () => {
    expect(tabKeyAction('ArrowRight', 2, 3, false)).toEqual({ kind: 'focus', index: 0 })
    expect(tabKeyAction('ArrowLeft', 0, 3, false)).toEqual({ kind: 'focus', index: 2 })
    expect(tabKeyAction('Home', 2, 3, false)).toEqual({ kind: 'focus', index: 0 })
    expect(tabKeyAction('End', 0, 3, false)).toEqual({ kind: 'focus', index: 2 })
    expect(tabKeyAction('ArrowRight', 0, 3, true)).toEqual({ kind: 'reorder', index: 1 })
    expect(tabKeyAction('ArrowLeft', 0, 3, true)).toBeNull()
    expect(tabKeyAction('Delete', 1, 3, false)).toEqual({ kind: 'close' })
    expect(tabKeyAction('x', 1, 3, false)).toBeNull()
    expect(tabKeyAction('ArrowRight', 0, 0, false)).toBeNull()
  })
})

describe('PaneTabStrip', () => {
  it('holds nothing but tabs: a tab nests nothing interactive, and its close button beside it is for the pointer alone', () => {
    const { tab, onClose } = setup({ onPin: vi.fn(), onUnpin: vi.fn() })
    for (const id of ['a', 'b', 'c']) {
      expect(tab(id).querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).toHaveLength(0)
      const cell = cellOf(tab(id))
      expect(cell.getAttribute('role')).toBe('presentation')
      expect(cell.querySelector('[data-pane-tab-pin]')).toBeNull()
      const button = tabButton(/^Close tab /, cell)
      expect(button.getAttribute('aria-hidden')).toBe('true')
      expect(button.tabIndex).toBe(-1)
    }
    // A tablist may own tabs alone: nothing else in it is exposed.
    const tablist = screen.getByRole('tablist')
    expect(within(tablist).queryAllByRole('button')).toHaveLength(0)
    expect(within(tablist).getAllByRole('tab')).toHaveLength(3)
    // The pointer still closes a tab with its button.
    fireEvent.click(tabButton(/^Close tab /, cellOf(tab('c'))))
    expect(onClose).toHaveBeenCalledWith('c')
  })

  it('renders an ARIA tablist with the active tab selected and a roving tab stop', () => {
    const { tab } = setup({ activeId: 'b' })
    expect(screen.getByRole('tablist')).toBeTruthy()
    expect(screen.getAllByRole('tab').map((node) => node.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
    expect(tab('b').tabIndex).toBe(0)
    expect(tab('a').tabIndex).toBe(-1)
    // Labels stay at or above text-secondary (>= 4.5:1 in every theme); the tertiary and quaternary ink is not.
    expect(cellOf(tab('a')).className).toContain('text-[var(--text-secondary)]')
    expect(cellOf(tab('a')).className).not.toMatch(/tertiary|quaternary/)
    expect(within(tab('a')).getByText('#1').className).not.toMatch(/tertiary|quaternary/)
    expect(tab('b').querySelector('[data-pane-tab-title]')?.className).toContain('italic')
    expect(tab('a').querySelector('[data-pane-tab-title]')?.className).not.toContain('italic')
    expect(tab('b').querySelector('[data-tab-run-ring]')).toBeTruthy()
  })

  it('marks a tab whose session is paused on a limit as waiting, with no running ring', () => {
    const tabs = TABS.map((item) => (item.id === 'c' ? { ...item, state: { activity: 'waiting' as const, queued: 0, unread: 0 } } : item))
    const { tab } = setup({ tabs })
    expect(tab('c').querySelector('[data-tab-state="waiting"]')).toBeTruthy()
    expect(tab('c').querySelector('[data-tab-run-ring]')).toBeNull()
    expect(screen.getByRole('tab', { name: 'Gamma, waiting' })).toBe(tab('c'))
  })

  it('activates on click, closes on × and middle-click, keeps a preview on double-click', () => {
    const { tab, onActivate, onClose, onKeep } = setup()
    fireEvent.click(tab('c'))
    expect(onActivate).toHaveBeenCalledWith('c')

    fireEvent.click(screen.getByLabelText('Close tab Gamma'))
    expect(onClose).toHaveBeenLastCalledWith('c')
    expect(onActivate).toHaveBeenCalledTimes(1)

    fireEvent.mouseDown(tab('a'), { button: 1 })
    expect(onClose).toHaveBeenLastCalledWith('a')
    fireEvent.mouseDown(tab('a'), { button: 0 })
    expect(onClose).toHaveBeenCalledTimes(2)

    fireEvent.doubleClick(tab('a'))
    expect(onKeep).not.toHaveBeenCalled()
    fireEvent.doubleClick(tab('b'))
    expect(onKeep).toHaveBeenCalledWith('b')
  })

  it('moves focus and activation with the arrow keys, wrapping at the ends', () => {
    const { tab, onActivate } = setup({ activeId: 'c' })
    fireEvent.keyDown(tab('c'), { key: 'ArrowRight' })
    expect(onActivate).toHaveBeenLastCalledWith('a')
    expect(document.activeElement).toBe(tab('a'))
    fireEvent.keyDown(tab('a'), { key: 'End' })
    expect(onActivate).toHaveBeenLastCalledWith('c')
  })

  // The strip sits in the title bar of the pane drawing its shown tab: a chat moved to by the arrows is drawn by a
  // pane of its own, whose strip is a new one. The keyboard has to land on that strip's tab, not on the page.
  it('hands the arrow-key focus on to the strip drawn after the move', () => {
    const first = setup({ activeId: 'a' })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    expect(first.onActivate).toHaveBeenLastCalledWith('b')
    first.unmount()
    const { container } = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(container.querySelector('[data-pane-tab-id="b"]'))
  })

  // Tab pressed right after an arrow, before the strip drawn after the move exists: the strip takes it (see 'Tab right
  // after an arrow'); with no control after the tabs it goes nowhere, and the shown tab keeps the focus.
  it('keeps the focus on the shown tab, not the body, when Tab came in the gap and nothing follows the tabs', () => {
    const first = setup({ activeId: 'a' })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    first.unmount()
    fireEvent.keyDown(document.body, { key: 'Tab' })
    const { container } = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(container.querySelector('[data-pane-tab-id="b"]'))
  })

  // The browser's Tab from the tabs lands on the strip's next control (its layout menu); the replacement strip then
  // destroys that control. Focus must go on to the same control of the new strip, not fall to the page body.
  it('puts the focus on the next control of the strip drawn after the move when Tab reached the one it replaced', () => {
    const menu = <button type="button">Layout</button>
    const first = setup({ activeId: 'a', focused: true, layoutMenu: menu })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    fireEvent.keyDown(first.tab('b'), { key: 'Tab' })
    const reached = screen.getByRole('button', { name: 'Layout' })
    reached.focus()
    first.unmount()
    expect(document.activeElement).toBe(document.body)
    const { container } = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(within(container).getByRole('button', { name: 'Layout' }))
  })

  it.each(['ArrowRight', 'Shift', 'Escape'])('still owes the focus to the strip drawn after the move when %s came in the gap (a held arrow, a modifier)', (key) => {
    const first = setup({ activeId: 'a' })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    first.unmount()
    fireEvent.keyDown(document.body, { key })
    const { container } = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(container.querySelector('[data-pane-tab-id="b"]'))
  })

  describe('Tab right after an arrow', () => {
    let after: HTMLElement
    beforeEach(() => { after = document.createElement('div'); document.body.append(after) })
    afterEach(() => after.remove())
    const redraw = (menu?: ReactNode) => render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)

    it('goes at once to the first control after the tab list, as a plain Tab from the tab does', () => {
      const menu = <button type="button">Layout</button>
      const first = setup({ activeId: 'a', focused: true, layoutMenu: menu })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      expect(fireEvent.keyDown(first.tab('b'), { key: 'Tab' })).toBe(false)
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Layout' }))
    })

    it('goes on to the same control of the strip drawn after it, when the strip is already gone and the browser would start from nowhere', () => {
      const menu = <button type="button">Layout</button>
      const first = setup({ activeId: 'a', focused: true, layoutMenu: menu })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      first.unmount()
      expect(document.activeElement).toBe(document.body)
      expect(fireEvent.keyDown(document.body, { key: 'Tab' })).toBe(false)
      const { container } = redraw(menu)
      expect(document.activeElement).toBe(within(container).getByRole('button', { name: 'Layout' }))
    })

    it('goes to the next control of the page when the strip has none of its own, never to the body', () => {
      const outside = document.createElement('input')
      after.append(outside)
      const first = setup({ activeId: 'a' })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      first.unmount()
      fireEvent.keyDown(document.body, { key: 'Tab' })
      // The strip is drawn at the start of the page, so the control in `after` follows its tabs.
      const host = document.createElement('div')
      document.body.prepend(host)
      render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />, { container: host })
      expect(document.activeElement).toBe(outside)
      host.remove()
    })
  })

  describe('Tab and Shift+Tab right after an arrow, once the strip drawn after it has the tab focused', () => {
    let page: HTMLElement
    beforeEach(() => { page = document.createElement('div'); document.body.prepend(page) })
    afterEach(() => { page.remove(); vi.restoreAllMocks() })
    const arrowRedraw = (menu?: ReactNode) => {
      const first = setup({ activeId: 'a', focused: true, layoutMenu: menu })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      first.unmount()
      const { container } = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
      expect(document.activeElement).toBe(container.querySelector('[data-pane-tab-id="b"]'))
      return container
    }

    it('still places Shift+Tab on the control before the tab list, where a browser would stop on the list itself first', () => {
      const before = document.createElement('button')
      page.append(before)
      arrowRedraw()
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })).toBe(false)
      expect(document.activeElement).toBe(before)
    })

    it('still places Tab on the first control after the tab list', () => {
      const container = arrowRedraw(<button type="button">Layout</button>)
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab' })).toBe(false)
      expect(document.activeElement).toBe(within(container).getByRole('button', { name: 'Layout' }))
    })

    it.each([false, true])('leaves the browser to move when focus went to another element in the second (a dialog, a menu, the composer; shift %s)', (shiftKey) => {
      const elsewhere = document.createElement('textarea')
      page.append(elsewhere)
      const container = arrowRedraw(<button type="button">Layout</button>)
      elsewhere.focus()
      expect(fireEvent.keyDown(elsewhere, { key: 'Tab', shiftKey })).toBe(true)
      expect(document.activeElement).toBe(elsewhere)
      expect(document.activeElement).not.toBe(within(container).getByRole('button', { name: 'Layout' }))
    })

    it('leaves the browser to move once the second has gone by', () => {
      const now = Date.now()
      arrowRedraw()
      vi.spyOn(Date, 'now').mockReturnValue(now + 1500)
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })).toBe(true)
    })

    it('leaves the browser to move on a second Tab', () => {
      page.append(document.createElement('button'))
      arrowRedraw()
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })).toBe(false)
      expect(fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })).toBe(true)
    })
  })

  describe('Shift+Tab right after an arrow', () => {
    // Controls of the page before the strip, in the order they are added; the strip is drawn after them.
    let page: HTMLElement
    beforeEach(() => { page = document.createElement('div'); document.body.prepend(page) })
    afterEach(() => page.remove())
    const control = (tag = 'button', attrs: Record<string, string> = {}) => {
      const node = document.createElement(tag)
      Object.entries(attrs).forEach(([name, value]) => node.setAttribute(name, value))
      page.append(node)
      return node
    }
    const redraw = (menu?: ReactNode) => render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    /** The strip took ArrowRight and went; the page body has the focus. */
    const arrowThenGone = (props: Partial<PaneTabStripProps> = {}) => {
      const first = setup({ activeId: 'a', focused: true, ...props })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      first.unmount()
      expect(document.activeElement).toBe(document.body)
    }

    // The old strip's tab stops still name the old active tab, so the browser's own move would land on it, and the
    // strip drawn after the arrow destroys it.
    it('goes at once to the control before the tab list when the old strip is still there, not to its own tab', () => {
      control()
      const near = control()
      const first = setup({ activeId: 'a', focused: true })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      expect(document.activeElement).toBe(first.tab('b'))
      expect(fireEvent.keyDown(first.tab('b'), { key: 'Tab', shiftKey: true })).toBe(false)
      expect(document.activeElement).toBe(near)
      first.unmount()
      redraw()
      expect(document.activeElement).toBe(near)
    })

    it('goes on to the control before the tab list of the strip drawn after it when the one it first reached went with the old strip', () => {
      const kept = control()
      const first = setup({ activeId: 'a', focused: true })
      const own = document.createElement('button')
      first.container.prepend(own)
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      fireEvent.keyDown(first.tab('b'), { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(own)
      first.unmount()
      own.remove()
      expect(document.activeElement).toBe(document.body)
      redraw()
      expect(document.activeElement).toBe(kept)
    })

    it('lands on the control just before the tab list, and holds the browser\'s own move back', () => {
      control()
      const near = control()
      const menu = <button type="button">Layout</button>
      arrowThenGone({ layoutMenu: menu })
      expect(fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })).toBe(false)
      const { container } = redraw(menu)
      expect(document.activeElement).toBe(near)
      expect(document.activeElement).not.toBe(within(container).getByRole('button', { name: 'Layout' }))
    })

    it('goes past controls that cannot take the keyboard, and is not drawn to the ones after the tab list', () => {
      const reachable = control()
      control('button', { disabled: '' })
      control('button', { 'aria-hidden': 'true' })
      control('div', { tabindex: '-1' })
      control('button', { hidden: '' })
      arrowThenGone()
      fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
      redraw()
      const after = document.createElement('button')
      document.body.append(after)
      expect(document.activeElement).toBe(reachable)
      after.remove()
    })

    it('leaves Shift+Tab to the browser when a strip is in the page and nothing lies before it', () => {
      const first = setup({ activeId: 'a', focused: true })
      fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
      expect(fireEvent.keyDown(first.tab('b'), { key: 'Tab', shiftKey: true })).toBe(true)
    })

    it('keeps the focus on the shown tab when nothing comes before the list, never on the body', () => {
      arrowThenGone()
      fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
      const { container } = redraw()
      expect(document.activeElement).toBe(container.querySelector('[data-pane-tab-id="b"]'))
    })

    it('is paid once: a second Tab in the gap is the browser\'s to move', () => {
      control()
      arrowThenGone()
      expect(fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })).toBe(false)
      expect(fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })).toBe(true)
      redraw()
      expect(document.activeElement).toBe(document.body)
    })

    it('is owed to nobody after a pointer press', () => {
      control()
      arrowThenGone()
      fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true })
      fireEvent.pointerDown(document.body)
      redraw()
      expect(document.activeElement).toBe(document.body)
    })
  })

  it('owes nothing after a second Tab: the user is on their own', () => {
    const menu = <button type="button">Layout</button>
    const first = setup({ activeId: 'a', focused: true, layoutMenu: menu })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    fireEvent.keyDown(first.tab('b'), { key: 'Tab' })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    first.unmount()
    render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" focused layoutMenu={menu} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(document.body)
  })

  it('takes no focus for the strip drawn after the move when focus went to another element with no key', () => {
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    const first = setup({ activeId: 'a' })
    fireEvent.keyDown(first.tab('a'), { key: 'ArrowRight' })
    first.unmount()
    outside.focus()
    render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  it('does not pull focus back into the strip once it has left for another element', () => {
    const outside = document.createElement('input')
    document.body.appendChild(outside)
    const { tab, onActivate } = setup({ activeId: 'a' })
    // The activation itself is where focus moves on (as a Tab's move does between the key and the deferred focus).
    onActivate.mockImplementation(() => outside.focus())
    fireEvent.keyDown(tab('a'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })

  describe('a click on a chat tab', () => {
    function pane(id: string) {
      const node = document.createElement('div')
      node.dataset.chatPaneSession = id
      node.innerHTML = '<textarea data-chat-textarea></textarea>'
      document.body.appendChild(node)
      return node
    }

    it('focuses that chat\'s composer once it is mounted, when the pointer made the click', async () => {
      const { tab } = setup({ activeId: 'a' })
      fireEvent.pointerDown(cellOf(tab('c')), { button: 0 })
      fireEvent.click(cellOf(tab('c')))
      const node = pane('c')
      await vi.waitFor(() => expect(document.activeElement).toBe(node.querySelector('textarea')))
      node.remove()
    })

    it('focuses a composer that is mounted already', async () => {
      const node = pane('c')
      const { tab } = setup({ activeId: 'a' })
      fireEvent.pointerDown(cellOf(tab('c')), { button: 0 })
      fireEvent.click(cellOf(tab('c')))
      await vi.waitFor(() => expect(document.activeElement).toBe(node.querySelector('textarea')))
      node.remove()
    })

    it('leaves the focus alone for a click with no pointer press before it (the keyboard\'s)', async () => {
      const node = pane('c')
      const { tab } = setup({ activeId: 'a' })
      fireEvent.click(cellOf(tab('c')))
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      expect(document.activeElement).toBe(document.body)
      node.remove()
    })

    it('leaves the focus alone for a tab that is no chat', async () => {
      const file = pane('doc')
      const { tab } = setup({ activeId: 'a', tabs: [...TABS, { id: 'doc', title: 'Doc', kind: 'file' }] })
      fireEvent.pointerDown(cellOf(tab('doc')), { button: 0 })
      fireEvent.click(cellOf(tab('doc')))
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      expect(document.activeElement).toBe(document.body)
      file.remove()
    })

    it('stops waiting for a composer once a pointer press landed elsewhere', async () => {
      const { tab } = setup({ activeId: 'a' })
      fireEvent.pointerDown(cellOf(tab('c')), { button: 0 })
      fireEvent.click(cellOf(tab('c')))
      fireEvent.pointerDown(document.body, { button: 0 })
      const node = pane('c')
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      await Promise.resolve()
      expect(document.activeElement).toBe(document.body)
      node.remove()
    })

    it('stops waiting for a composer once the user pressed or typed elsewhere', async () => {
      const { tab } = setup({ activeId: 'a' })
      fireEvent.pointerDown(cellOf(tab('c')), { button: 0 })
      fireEvent.click(cellOf(tab('c')))
      fireEvent.keyDown(document.body, { key: 'Tab' })
      const node = pane('c')
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      await Promise.resolve()
      expect(document.activeElement).toBe(document.body)
      node.remove()
    })
  })

  it('owes no focus to a strip drawn later for no key: a click or another group', () => {
    const first = setup({ activeId: 'a' })
    fireEvent.click(first.tab('b'))
    first.unmount()
    const other = render(<PaneTabStrip groupId="g2" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(document.body)
    other.unmount()
    const again = render(<PaneTabStrip groupId="g1" tabs={TABS} activeId="b" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(document.activeElement).toBe(document.body)
    again.unmount()
  })

  it('closes the focused tab on Delete and reorders on Alt+Arrow', () => {
    const { tab, onClose, onReorder } = setup()
    fireEvent.keyDown(tab('b'), { key: 'Delete' })
    expect(onClose).toHaveBeenCalledWith('b')
    fireEvent.keyDown(tab('b'), { key: 'ArrowRight', altKey: true })
    expect(onReorder).toHaveBeenCalledWith('b', 2)
    fireEvent.keyDown(tab('c'), { key: 'ArrowRight', altKey: true })
    expect(onReorder).toHaveBeenCalledTimes(1)
  })

  it('re-orders a tab dragged within its own strip', () => {
    const { tab, strip, onReorder, onMoveIn } = setup()
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(tab('a'), { dataTransfer })
    expect(dataTransfer.types).toContain(PANE_TAB_DND_MIME)
    dragAt('dragover', strip, dataTransfer, 260)
    expect(cellOf(tab('c')).getAttribute('data-drop-after')).toBe('true')
    dragAt('drop', strip, dataTransfer, 260)
    expect(onReorder).toHaveBeenCalledWith('a', 2)
    expect(onMoveIn).not.toHaveBeenCalled()
    expect(tab('c').hasAttribute('data-drop-after')).toBe(false)
  })

  it('does nothing when a tab is dropped back where it was', () => {
    const { tab, strip, onReorder } = setup()
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(tab('b'), { dataTransfer })
    dragAt('drop', strip, dataTransfer, 160)
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('accepts a tab from another strip at the insertion slot', () => {
    const { strip, onMoveIn, onReorder } = setup()
    const dataTransfer = fakeDataTransfer({ [PANE_TAB_DND_MIME]: JSON.stringify({ groupId: 'g2', tabId: 'z' }) })
    dragAt('dragover', strip, dataTransfer, 120)
    dragAt('drop', strip, dataTransfer, 120)
    expect(onMoveIn).toHaveBeenCalledWith('g2', 'z', 1)
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('adds a chat dragged from the sidebar as a tab, and ignores unrelated drags', () => {
    const { strip, onDropSession, onMoveIn } = setup()
    dragAt('drop', strip, fakeDataTransfer({ [CHAT_SESSION_DND_MIME]: 'sess-9' }), 5)
    expect(onDropSession).toHaveBeenCalledWith('sess-9', 0)

    const other = fakeDataTransfer({ 'text/plain': 'x' })
    const event = new Event('dragover', { bubbles: true, cancelable: true })
    Object.assign(event, { dataTransfer: other, clientX: 0 })
    strip.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(onMoveIn).not.toHaveBeenCalled()
  })

  it('stops drop events so a pane-level drop target does not also act on them', () => {
    const outer = vi.fn()
    const onDropSession = vi.fn()
    render(
      <div onDrop={outer}>
        <PaneTabStrip groupId="g1" tabs={TABS} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} onDropSession={onDropSession} />
      </div>,
    )
    dragAt('drop', screen.getByTestId('pane-tab-strip'), fakeDataTransfer({ [CHAT_SESSION_DND_MIME]: 's' }), 0)
    expect(onDropSession).toHaveBeenCalledWith('s', expect.any(Number))
    expect(outer).not.toHaveBeenCalled()
  })

  it('keeps the keys it handles away from the window-level shortcuts', () => {
    // Delete and Backspace are also the app's delete-session keys, listening on window.
    const onWindowKey = vi.fn()
    window.addEventListener('keydown', onWindowKey)
    try {
      const { tab, onClose } = setup()
      fireEvent.keyDown(tab('b'), { key: 'Delete' })
      fireEvent.keyDown(tab('b'), { key: 'Backspace' })
      fireEvent.keyDown(tab('b'), { key: 'ArrowRight' })
      fireEvent.keyDown(tab('b'), { key: 'Home' })
      expect(onClose).toHaveBeenCalledTimes(2)
      expect(onWindowKey).not.toHaveBeenCalled()

      fireEvent.keyDown(tab('b'), { key: 'x' })
      expect(onWindowKey).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', onWindowKey)
    }
  })

  it('marks the shown tab of the focused strip only, in the accent', () => {
    const { container, rerender } = setup({ focused: true })
    expect(container.querySelectorAll('[data-pane-tab-marker]')).toHaveLength(1)
    expect(container.querySelector('[data-pane-tab-cell="a"][data-pane-tab-marker]')).toBeTruthy()
    expect(container.querySelector('[data-pane-tab-id="a"] [data-pane-tab-title]')!.className).toContain('text-[var(--accent-soft-foreground)]')
    rerender(<PaneTabStrip groupId="g1" tabs={TABS} activeId="a" focused={false} onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(container.querySelectorAll('[data-pane-tab-marker]')).toHaveLength(0)
    expect(container.querySelector('[data-pane-tab-id="a"] [data-pane-tab-title]')!.className).not.toContain('accent-soft-foreground')
  })

  it('names a tab\'s close control apart from the pane\'s own close', () => {
    const { container } = setup()
    const labels = [...container.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))
    expect(labels).toHaveLength(3)
    expect(labels.every((label) => /^Close tab /.test(label ?? ''))).toBe(true)
  })

  it('scrolls sideways on a vertical wheel when the strip overflows', () => {
    const { strip } = setup()
    fireEvent.wheel(strip, { deltaY: 40, deltaX: 0 })
    expect(strip.scrollLeft).toBe(40)
  })

  it('keeps the active tab in view', () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const { rerender } = setup()
    rerender(<PaneTabStrip groupId="g1" tabs={TABS} activeId="c" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} />)
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest', inline: 'nearest' })
  })
})

describe('the strip\'s edges', () => {
  it('fades an end only where tabs run past it, and starts the first tab clear of the edge without a dead gap', () => {
    const { container } = setup()
    const strip = container.querySelector<HTMLElement>('[data-testid="pane-tab-strip"]')!
    expect(strip.className).toContain('pl-2')
    Object.defineProperty(strip, 'scrollWidth', { value: 900, configurable: true })
    Object.defineProperty(strip, 'clientWidth', { value: 300, configurable: true })
    act(() => { fireEvent.scroll(strip) })
    expect([strip.hasAttribute('data-fade-start'), strip.hasAttribute('data-fade-end')]).toEqual([false, true])
    Object.defineProperty(strip, 'scrollLeft', { value: 600, configurable: true })
    act(() => { fireEvent.scroll(strip) })
    expect([strip.hasAttribute('data-fade-start'), strip.hasAttribute('data-fade-end')]).toEqual([true, false])
  })
})
