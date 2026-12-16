import { describe, expect, it } from 'vitest'
import { snapLayout, snapOptions, splitRightLayout, type SnapOption } from '../layout-snap'
import { isNewChatTabId } from '../tab-kind'
import { createSplitLayout, findGroup, groupOfSession, groupsOf, placeTab, type LayoutNode, type SplitLayout } from '../split-layout'
import { MIN_PANE_HEIGHT, MIN_PANE_WIDTH } from '../split-geometry'

const GAP = 8

/** One pane holding `tabs`, the first shown. */
function onePane(tabs: string[]): { layout: SplitLayout; groupId: string } {
  let layout = createSplitLayout([tabs[0]], tabs[0])
  const groupId = groupsOf(layout)[0].id
  for (const tab of tabs.slice(1)) layout = placeTab(layout, groupId, tab)
  layout = placeTab(layout, groupId, tabs[0], 0)
  return { layout, groupId }
}

/** The tree as nested arrays of each group's tabs, with the direction of each split. */
function shape(node: LayoutNode | null): unknown {
  if (!node) return null
  return node.type === 'group' ? node.tabs : { [node.direction]: node.children.map(shape) }
}

const byId = (options: SnapOption[]) => Object.fromEntries(options.map((option) => [option.id, option]))

describe('snapLayout: the layout menu snaps the focused pane', () => {
  it('splits right: the shown tab moves to a new pane beside its own, which takes focus', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c'])
    const next = snapLayout(layout, groupId, 'split-right', 1)
    expect(shape(next.root)).toEqual({ row: [['b', 'c'], ['a']] })
    expect(next.focusedGroupId).toBe(groupOfSession(next, 'a')?.id)
  })

  it('splits down: the same, stacked', () => {
    const { layout, groupId } = onePane(['a', 'b'])
    expect(shape(snapLayout(layout, groupId, 'split-down', 1).root)).toEqual({ column: [['b'], ['a']] })
  })

  it('snaps 2 × 2: the shown tab and the two most recently used after it fill the other three quarters', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c', 'd', 'e'])
    const next = snapLayout(layout, groupId, 'grid-2x2', 1)
    // The pane keeps what is left; the shown tab goes top right, then the next most recent fill the bottom row.
    expect(shape(next.root)).toEqual({ row: [{ column: [['b', 'c'], ['e']] }, { column: [['a'], ['d']] }] })
    expect(groupsOf(next)).toHaveLength(4)
    expect(next.focusedGroupId).toBe(groupOfSession(next, 'a')?.id)
  })

  it('snaps only the focused pane, leaving the panes beside it alone', () => {
    const { layout: start, groupId } = onePane(['a', 'b'])
    const withSide = snapLayout(start, groupId, 'split-right', 1)
    const other = groupOfSession(withSide, 'a')!.id
    const withMore = placeTab(withSide, other, 'c')
    const next = snapLayout(withMore, other, 'split-down', 1)
    expect(shape(next.root)).toEqual({ row: [['b'], { column: [['a'], ['c']] }] })
  })

  it('arranges an auto layout first, as the columns on screen, then snaps', () => {
    const auto = createSplitLayout(['a', 'x'], 'a')
    expect(auto.auto).toBe(true)
    const groupId = groupOfSession(auto, 'a')!.id
    const next = snapLayout(placeTab(auto, groupId, 'b'), groupId, 'split-right', 2)
    expect(next.auto).toBe(false)
    expect(shape(next.root)).toEqual({ row: [['a'], ['b'], ['x']] })
  })

  it('leaves the layout alone when the pane has one tab, or no such pane', () => {
    const { layout, groupId } = onePane(['a'])
    expect(snapLayout(layout, groupId, 'split-right', 1)).toBe(layout)
    expect(snapLayout(layout, 'nope', 'split-right', 1)).toBe(layout)
  })
})

describe('snapOptions: each option says whether it fits the pane, and why not', () => {
  const wide = { width: 2 * MIN_PANE_WIDTH + GAP, height: 2 * MIN_PANE_HEIGHT + GAP }

  it('offers all three when the pane can hold them at the 360px minimum', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c', 'd'])
    const options = byId(snapOptions(layout, groupId, wide, GAP))
    expect(options['split-right']).toEqual({ id: 'split-right', label: 'Split right', disabled: false })
    expect(options['split-down']).toEqual({ id: 'split-down', label: 'Split down', disabled: false })
    expect(options['grid-2x2']).toEqual({ id: 'grid-2x2', label: '2 × 2', disabled: false })
  })

  it('disables split right and 2 × 2 a pixel under two 360px panes, saying so', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c', 'd'])
    const options = byId(snapOptions(layout, groupId, { ...wide, width: wide.width - 1 }, GAP))
    expect(options['split-right']).toMatchObject({ disabled: true, reason: 'Too narrow: each pane needs 360px' })
    expect(options['grid-2x2']).toMatchObject({ disabled: true, reason: 'Too narrow: each pane needs 360px' })
    expect(options['split-down'].disabled).toBe(false)
  })

  it('disables split down and 2 × 2 when the pane is too short for two', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c', 'd'])
    const options = byId(snapOptions(layout, groupId, { ...wide, height: wide.height - 1 }, GAP))
    expect(options['split-down']).toMatchObject({ disabled: true, reason: `Too short: each pane needs ${MIN_PANE_HEIGHT}px` })
    expect(options['grid-2x2'].disabled).toBe(true)
    expect(options['split-right'].disabled).toBe(false)
  })

  it('disables what needs more tabs than the pane holds', () => {
    const { layout, groupId } = onePane(['a', 'b'])
    const options = byId(snapOptions(layout, groupId, wide, GAP))
    expect(options['split-right'].disabled).toBe(false)
    expect(options['grid-2x2']).toMatchObject({ disabled: true, reason: 'Needs 4 tabs in this pane' })
    const lone = onePane(['a'])
    expect(byId(snapOptions(lone.layout, lone.groupId, wide, GAP))['split-right']).toMatchObject({ disabled: true, reason: 'Needs 2 tabs in this pane' })
  })

  it('disables what would make more panes than the window shows, so no pane is pushed out of view', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c', 'd'])
    // One pane now; a window that shows two has room for a split but not for a 2 × 2.
    const options = byId(snapOptions(layout, groupId, wide, GAP, 2))
    expect(options['split-right'].disabled).toBe(false)
    expect(options['grid-2x2']).toMatchObject({ disabled: true, reason: 'No room: this window shows 2 panes at most' })
    expect(byId(snapOptions(layout, groupId, wide, GAP, 1))['split-down']).toMatchObject({ disabled: true, reason: 'No room: this window shows 1 pane at most' })
  })

  it('offers nothing for a pane that is gone', () => {
    const { layout } = onePane(['a', 'b'])
    expect(snapOptions(layout, 'gone', wide, GAP).every((option) => option.disabled)).toBe(true)
    expect(findGroup(layout, 'gone')).toBeNull()
  })
})

/** A pane with room for two across. */
const room = { box: { width: 2000, height: 800 }, gap: GAP, cap: Infinity }

describe('splitRightLayout: the Split right command', () => {
  it('snaps a pane with several tabs as the layout menu does', () => {
    const { layout, groupId } = onePane(['a', 'b', 'c'])
    expect(shape(splitRightLayout(layout, groupId, 1, room).root)).toEqual({ row: [['b', 'c'], ['a']] })
  })

  it('splits a lone tab with a new chat in the new pane, which takes focus', () => {
    const { layout, groupId } = onePane(['a'])
    const next = splitRightLayout(layout, groupId, 1, room)
    const [left, right] = groupsOf(next)
    expect(left.tabs).toEqual(['a'])
    expect(right.tabs).toHaveLength(1)
    expect(isNewChatTabId(right.tabs[0])).toBe(true)
    expect(next.focusedGroupId).toBe(right.id)
  })

  it('numbers each new composer apart, so a second split does not reuse the first', () => {
    const { layout, groupId } = onePane(['a'])
    const once = splitRightLayout(layout, groupId, 1, room)
    const twice = splitRightLayout(once, groupsOf(once)[1].id, 1, room)
    const tabs = groupsOf(twice).flatMap((group) => group.tabs)
    expect(new Set(tabs).size).toBe(3)
  })

  it('leaves the layout alone with no such pane, no room for another pane, or too narrow a pane', () => {
    const { layout, groupId } = onePane(['a'])
    expect(splitRightLayout(layout, 'gone', 1, room)).toBe(layout)
    expect(splitRightLayout(layout, groupId, 1, { ...room, cap: 1 })).toBe(layout)
    expect(splitRightLayout(layout, groupId, 1, { box: { width: MIN_PANE_WIDTH * 2 - 1, height: 600 }, gap: 0, cap: Infinity })).toBe(layout)
    expect(splitRightLayout(layout, groupId, 1, { box: { width: MIN_PANE_WIDTH * 2 + GAP, height: 600 }, gap: GAP, cap: Infinity })).not.toBe(layout)
  })
})
