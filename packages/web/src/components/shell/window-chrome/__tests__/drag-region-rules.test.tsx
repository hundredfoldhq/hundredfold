import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PaneTabsContext, type PaneTabsBinding } from '@/components/chat/pane-tabs-context'
import { DocPane, DocPaneTitle } from '@/routes/chat/layout/doc-pane'
import { PaneTabStrip } from '@/routes/chat/layout/pane-tab-strip'
import { fakeWindow, installBridge, removeBridge } from './bridge'

/**
 * The shell's own drag script (tauri's window/scripts/drag.js) decides from the press's composed path whether a press
 * moves the window. This is that rule: a clickable element on the path blocks the drag unless it carries the
 * attribute itself, a bare attribute counts only when it is the very element pressed, and nothing else drags.
 */
const CLICKABLE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'SUMMARY'])
const INTERACTIVE_ROLES = new Set(['button', 'link', 'menuitem', 'tab', 'checkbox', 'radio', 'switch', 'option'])
function isClickable(el: HTMLElement): boolean {
  return CLICKABLE_TAGS.has(el.tagName)
    || (el.hasAttribute('contenteditable') && el.getAttribute('contenteditable') !== 'false')
    || (el.hasAttribute('tabindex') && el.getAttribute('tabindex') !== '-1')
    || INTERACTIVE_ROLES.has(el.getAttribute('role') ?? '')
}
function pressMovesWindow(target: HTMLElement): boolean {
  const path: HTMLElement[] = []
  for (let el: HTMLElement | null = target; el; el = el.parentElement) path.push(el)
  for (const el of path) {
    const attr = el.getAttribute('data-tauri-drag-region')
    if (isClickable(el) && attr === null) return false
    if (attr === null) continue
    if (attr === 'false') return false
    if (attr === 'deep') return true
    if (attr === '' || attr === 'true') return el === path[0]
  }
  return false
}

const regions = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('[data-tauri-drag-region]'))

function expectOnlyEmptySpace(root: ParentNode) {
  for (const region of regions(root)) {
    // Never on something a person presses, types in, or drags for another reason.
    expect(isClickable(region), region.outerHTML).toBe(false)
    expect(region.getAttribute('draggable'), region.outerHTML).toBeNull()
    expect(region.getAttribute('data-tauri-drag-region'), 'a deep region would take its children\'s presses').toBe('')
  }
  // And every press on a control, a tab or a draggable element leaves the window where it is.
  for (const pressed of Array.from(root.querySelectorAll<HTMLElement>('button, [role=tab], [draggable=true], input, a[href], [data-pane-tab-cell]'))) {
    expect(pressMovesWindow(pressed), pressed.outerHTML).toBe(false)
  }
}

const TABS = [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }]
const strip = () => <PaneTabStrip groupId="g1" tabs={TABS} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} onReorder={vi.fn()} onMoveIn={vi.fn()} onCloseAll={vi.fn()} focused />

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const binding: PaneTabsBinding = { renderStrip: () => null, hasStrips: false, keep: () => {}, shownDoc: () => null, closable: () => true, closeAll: () => {} }
const DRAG = { draggable: true as const, onDragStart: () => {}, onDragEnd: () => {} }

describe('where a press moves the window', () => {
  afterEach(removeBridge)

  it('is the empty space of a tab strip, never a tab or a control', () => {
    installBridge('linux', fakeWindow().controls)
    const { container } = render(strip())
    expect(regions(container).length).toBeGreaterThan(0)
    expectOnlyEmptySpace(container)
    const tablist = container.querySelector<HTMLElement>('[role=tablist]')!
    expect(pressMovesWindow(tablist)).toBe(true)
    for (const tab of Array.from(container.querySelectorAll<HTMLElement>('[role=tab]'))) expect(pressMovesWindow(tab)).toBe(false)
  })

  it('is the space after a lone document\'s label, which stays draggable as a tab', () => {
    installBridge('windows', fakeWindow().controls)
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <PaneTabsContext.Provider value={binding}>
          <DocPane doc={{ kind: 'todo', todoId: 'SAN-1' }} active header={<DocPaneTitle doc={{ kind: 'todo', todoId: 'SAN-1' }} active drag={DRAG} onClose={vi.fn()} />} />
        </PaneTabsContext.Provider>
      </QueryClientProvider>,
    )
    expectOnlyEmptySpace(container)
    const title = container.querySelector<HTMLElement>('[data-testid=doc-pane-title]')!
    expect(title.getAttribute('draggable')).toBe('true')
    expect(title.hasAttribute('data-tauri-drag-region')).toBe(false)
    const space = container.querySelector<HTMLElement>('[data-window-drag-space]')!
    expect(pressMovesWindow(space)).toBe(true)
    // The label, the close-all and the close buttons are not the space.
    expect(pressMovesWindow(container.querySelector<HTMLElement>('[data-pane-tab-title]')!)).toBe(false)
  })

  it('never exists in a browser: the same rows carry no attribute', () => {
    removeBridge()
    const { container } = render(strip())
    expect(regions(container)).toHaveLength(0)
    expect(container.querySelector('[data-window-drag-space]')).toBeNull()
  })

  it('never exists on a phone shell', () => {
    installBridge('ios', fakeWindow().controls)
    const { container } = render(strip())
    expect(regions(container)).toHaveLength(0)
  })

  it('the rule itself: a clickable on the path blocks, a bare region drags only where pressed', () => {
    const host = document.createElement('div')
    host.setAttribute('data-tauri-drag-region', '')
    const button = document.createElement('button')
    const span = document.createElement('span')
    host.append(button, span)
    expect(pressMovesWindow(host)).toBe(true)
    expect(pressMovesWindow(span)).toBe(false)
    expect(pressMovesWindow(button)).toBe(false)
    host.setAttribute('data-tauri-drag-region', 'deep')
    expect(pressMovesWindow(span)).toBe(true)
    expect(pressMovesWindow(button)).toBe(false)
  })
})
