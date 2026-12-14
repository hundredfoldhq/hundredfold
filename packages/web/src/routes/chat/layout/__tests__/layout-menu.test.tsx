import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { preloadMenuPopup } from '@/components/ui/menu-root'
import { LayoutMenu } from '../layout-menu'
import { createSplitLayout, groupsOf, placeTab, type SplitLayout } from '../split-layout'
import { MIN_PANE_WIDTH } from '../split-geometry'

beforeAll(async () => { await preloadMenuPopup() })

// A desktop window, which shows four panes (grid-layout.ts capForViewport); jsdom's own is narrower.
const jsdomWindow = { width: window.innerWidth, height: window.innerHeight }
const resize = (width: number, height: number) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
}
beforeEach(() => resize(1440, 900))
afterEach(() => resize(jsdomWindow.width, jsdomWindow.height))

function pane(tabs: string[]): { layout: SplitLayout; groupId: string } {
  let layout = createSplitLayout([tabs[0]], tabs[0])
  const groupId = groupsOf(layout)[0].id
  for (const tab of tabs.slice(1)) layout = placeTab(layout, groupId, tab)
  return { layout, groupId }
}

/** The menu inside a grid pane drawn `width` × `height`, as the strip of a split grid holds it. */
function mount(tabs: string[], width: number, height: number) {
  const { layout, groupId } = pane(tabs)
  const onSnap = vi.fn()
  render(
    <div data-testid="chat-grid" data-columns="1">
      <div data-chat-grid-pane="a" ref={(node) => { if (node) node.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) }}>
        <LayoutMenu layout={layout} groupId={groupId} onSnap={onSnap} />
      </div>
    </div>,
  )
  return { onSnap }
}

const item = (name: RegExp) => screen.getByRole('menuitem', { name })

describe('LayoutMenu', () => {
  it('offers split right, split down and 2 × 2 for a pane that holds them, and snaps on a pick', async () => {
    const { onSnap } = mount(['a', 'b', 'c', 'd'], 1100, 800)
    await userEvent.click(screen.getByRole('button', { name: 'Layout: split and snap' }))
    for (const name of [/^Split right/, /^Split down/, /^2 × 2/]) expect(item(name).getAttribute('aria-disabled')).not.toBe('true')
    await userEvent.click(item(/^Split right/))
    expect(onSnap).toHaveBeenCalledWith('split-right', 1)
  })

  it('disables what would take a pane under 360px, with the reason, and does nothing on a pick', async () => {
    const { onSnap } = mount(['a', 'b', 'c', 'd'], 2 * MIN_PANE_WIDTH - 1, 800)
    await userEvent.click(screen.getByRole('button', { name: 'Layout: split and snap' }))
    expect(item(/^Split right/).getAttribute('aria-disabled')).toBe('true')
    expect(item(/^Split right/).textContent).toContain('Too narrow: each pane needs 360px')
    expect(item(/^2 × 2/).getAttribute('aria-disabled')).toBe('true')
    expect(item(/^Split down/).getAttribute('aria-disabled')).not.toBe('true')
    await userEvent.click(item(/^Split right/))
    expect(onSnap).not.toHaveBeenCalled()
  })

  it('turns off what would make more panes than the window shows', async () => {
    resize(1024, 768)
    mount(['a', 'b', 'c', 'd'], 1100, 800)
    await userEvent.click(screen.getByRole('button', { name: 'Layout: split and snap' }))
    expect(item(/^2 × 2/).getAttribute('aria-disabled')).toBe('true')
    expect(item(/^2 × 2/).textContent).toMatch(/No room: this window shows \d+ panes? at most/)
  })

  it('says why 2 × 2 is off for a pane with too few tabs', async () => {
    mount(['a', 'b'], 1100, 800)
    await userEvent.click(screen.getByRole('button', { name: 'Layout: split and snap' }))
    expect(item(/^2 × 2/).textContent).toContain('Needs 4 tabs in this pane')
  })
})
