import { afterEach, describe, expect, it } from 'vitest'
import { startWindowChrome } from '@/components/shell/window-chrome/window-chrome-state'
import { fakeWindow, installBridge, removeBridge } from '@/components/shell/window-chrome/__tests__/bridge'
import { focusWorkingSetSession, createWorkingSet } from '../working-set'
import {
  capForViewport,
  columnsThatFit,
  layoutFor,
  overflowForViewport,
} from '../grid-layout'

describe('chat grid layout beside the macOS window buttons', () => {
  afterEach(() => removeBridge())

  it('counts the 16px the rail widens by, so a boundary window does not promise a column that will not fit', () => {
    // Two columns need 1080px with the plain 56px rail; 1085px is inside that, and 16px short once the rail is 72px.
    expect(columnsThatFit(1085)).toBe(2)
    installBridge('macos', fakeWindow().controls)
    const stop = startWindowChrome()
    expect(columnsThatFit(1085)).toBe(1)
    expect(columnsThatFit(1096)).toBe(2)
    stop()
  })
})

describe('chat grid layout', () => {
  it('lays one pane out without grid chrome and four panes as a 2x2 desktop grid', () => {
    expect(layoutFor(1, 1440, 900)).toEqual({ columns: 1, rows: 1 })
    expect(layoutFor(2, 1440, 900)).toEqual({ columns: 2, rows: 1 })
    expect(layoutFor(3, 1440, 900)).toEqual({ columns: 2, rows: 2 })
    expect(layoutFor(4, 1440, 900)).toEqual({ columns: 2, rows: 2 })
  })

  // Both acceptance viewports are pinned here because the e2e drop matrix derives its pane
  // counts from capForViewport rather than from literals. A silent change to MIN_PANE_WIDTH
  // moves the cap, and an e2e matrix that no longer reaches it would keep passing while
  // testing nothing at the cap -- which is exactly what a 480 -> 340 change did once.
  // Plan D11: no desktop pane is narrower than 360px, so the cap counts 360px columns. Three of them
  // do not fit beside the chrome at 1440, which holds four panes now, not six.
  it('holds four panes at 1440x900 and eight at 1920x1080', () => {
    expect(capForViewport(1440, 900)).toBe(4)
    expect(capForViewport(1920, 1080)).toBe(8)
  })

  it('never lays a pane out narrower than 360px at any desktop window', () => {
    for (const [width, height] of [[1024, 640], [1024, 768], [1100, 900], [1280, 800], [1440, 900], [1680, 1050], [1920, 1080], [2560, 1440]]) {
      const cap = capForViewport(width, height)
      for (let count = 1; count <= cap; count += 1) {
        const { columns } = layoutFor(count, width, height)
        // The thread beside the rail and the chat list at its default width, less the grid's inset and gutters.
        const paneWidth = (width - 56 - 280 - 16 - 8 * (columns - 1)) / columns
        expect(columns === 1 || paneWidth >= 360, `${count} panes at ${width}x${height}: ${columns} columns of ${paneWidth}px`).toBe(true)
      }
    }
  })

  it('grows on an ultrawide and shrinks again around 1100px', () => {
    const ultrawide = capForViewport(2560, 1440)
    const narrow = capForViewport(1100, 900)

    expect(ultrawide).toBeGreaterThan(4)
    expect(narrow).toBeLessThan(ultrawide)
    expect(narrow).toBe(4)
  })

  it('never falls below the two-pane desktop floor, stacked where two columns do not fit', () => {
    expect(capForViewport(1024, 640)).toBe(2)
    expect(layoutFor(2, 1024, 640)).toEqual({ columns: 1, rows: 2 })
  })

  it('folds least-recently-focused members without folding the focused pane', () => {
    let state = createWorkingSet(['a', 'b', 'c', 'd', 'e', 'f'], 'f')
    state = focusWorkingSetSession(state, 'b')

    const overflow = overflowForViewport(state, 1100, 900)

    expect(overflow.visible.sessionIds).toEqual(['b', 'd', 'e', 'f'])
    expect(overflow.visible.focusedId).toBe('b')
    expect(overflow.foldedIds).toEqual(['a', 'c'])
  })

  it('reserves a capped pane for the composer without mutating the stored set', () => {
    const state = createWorkingSet(['a', 'b', 'c', 'd'], 'a')

    const composing = overflowForViewport(state, 1440, 900, 1)

    expect(capForViewport(1440, 900)).toBe(4)
    expect(composing.visible.sessionIds).toHaveLength(3)
    expect(composing.foldedIds).toHaveLength(1)
    expect(state.sessionIds).toEqual(['a', 'b', 'c', 'd'])
    expect(overflowForViewport(state, 1440, 900).visible.sessionIds).toEqual(state.sessionIds)
  })
})
