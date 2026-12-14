import type { SplitLayout } from '../layout/split-layout'

/** A layout holding `ids` in one pane, `front` the tab in front: what the phone's strip reads (usePhoneStrip). */
export function stripLayout(ids: readonly string[], front: string | null): SplitLayout {
  if (ids.length === 0) return { root: null, auto: true, focusedGroupId: null, focusHistory: [], pinned: [], nextId: 1, tabState: {} }
  return {
    root: { type: 'group', id: 'g1', tabs: [...ids], activeTab: front && ids.includes(front) ? front : ids[0]! },
    auto: false,
    focusedGroupId: 'g1',
    focusHistory: [...ids],
    pinned: [],
    nextId: 2,
    tabState: {},
  }
}
