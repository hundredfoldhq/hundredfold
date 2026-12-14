import { describe, expect, it } from 'vitest'
import { displayOrder, groupStripTabs, runsOf, storedSlot, todoOfTab, type StripEntry, type TabGroupInputs } from '../tab-groups'
import { todoBoardTabId, todoTabId } from '../core-tab-ids'
import { viewTabId } from '../view-tab'
import { fileTabId } from '../file-tab'

const attachment = viewTabId({ url: '/api/work-items/PLT-214/attachments/wia_0123456789ab', name: 'profile.png' })
const loose = viewTabId({ url: '/api/files/shot-1', name: 'shot.png' })

/** Sessions s1 and s2 work PLT-214; s3 works SUP-79; s4 is linked to nothing. */
const inputs: TabGroupInputs = {
  sessionTodo: (id) => ({ s1: 'PLT-214', s2: 'PLT-214', s3: 'SUP-79' } as Record<string, string>)[id] ?? null,
  tabState: { [attachment]: { openedFrom: 'PLT-214' } },
}

const todoOf = (id: string) => todoOfTab(id, inputs)

describe('todoOfTab: membership is computed from the tab and the session records (plan D14)', () => {
  it('reads a Todo tab and a sub-board tab as their own Todo', () => {
    expect(todoOf(todoTabId('PLT-214'))).toBe('PLT-214')
    expect(todoOf(todoBoardTabId('PLT-214'))).toBe('PLT-214')
  })

  it('reads a chat as the Todo its session is linked to, and an unlinked chat as none', () => {
    expect(todoOf('s1')).toBe('PLT-214')
    expect(todoOf('s4')).toBeNull()
  })

  it('reads a view tab as the Todo it was opened from, and one with no openedFrom as none', () => {
    expect(todoOf(attachment)).toBe('PLT-214')
    expect(todoOf(loose)).toBeNull()
  })

  it('ignores an openedFrom that names no Todo, and gives no other kind a Todo', () => {
    expect(todoOfTab(loose, { ...inputs, tabState: { [loose]: { openedFrom: 'not a todo' } } })).toBeNull()
    expect(todoOfTab(loose, { ...inputs, tabState: { [loose]: 'PLT-214' } })).toBeNull()
    expect(todoOf(fileTabId({ path: 'src/a.ts', sessionId: 's1' }))).toBeNull()
    expect(todoOf('app:settings')).toBeNull()
  })
})

describe('groupStripTabs: a strip\'s tabs with each Todo\'s members kept together', () => {
  it('pulls a Todo\'s members together where its first member stands, headed by the Todo tab', () => {
    const tabs = ['s4', 's1', 'app:org', todoTabId('PLT-214'), 's3', attachment, 's2']
    const entries = groupStripTabs(['app:org', ...tabs.filter((id) => id !== 'app:org')], [], todoOf)
    expect(entries).toEqual<StripEntry[]>([
      { type: 'tab', id: 'app:org' },
      { type: 'tab', id: 's4' },
      { type: 'group', todoId: 'PLT-214', head: todoTabId('PLT-214'), members: ['s1', attachment, 's2'] },
      { type: 'tab', id: 's3' },
    ])
  })

  it('draws a group with no Todo tab open headless, its members in their own order', () => {
    expect(groupStripTabs(['s2', 's4', 's1'], [], todoOf)).toEqual<StripEntry[]>([
      { type: 'group', todoId: 'PLT-214', head: null, members: ['s2', 's1'] },
      { type: 'tab', id: 's4' },
    ])
  })

  it('makes no group of one tab: a lone member, even the Todo tab itself, is an ordinary tab', () => {
    expect(groupStripTabs([todoTabId('SUP-79'), 's1', 's4'], [], todoOf)).toEqual<StripEntry[]>([
      { type: 'tab', id: todoTabId('SUP-79') },
      { type: 'tab', id: 's1' },
      { type: 'tab', id: 's4' },
    ])
  })

  it('keeps pinned tabs first and out of any group: the rest of the Todo still groups', () => {
    const entries = groupStripTabs(['s1', 's4', todoTabId('PLT-214'), 's2'], ['s1'], todoOf)
    expect(entries).toEqual<StripEntry[]>([
      { type: 'tab', id: 's1' },
      { type: 'tab', id: 's4' },
      { type: 'group', todoId: 'PLT-214', head: todoTabId('PLT-214'), members: ['s2'] },
    ])
  })

  it('keeps app tabs first, then pinned tabs, then the rest, whatever order they were given in', () => {
    const entries = groupStripTabs(['s1', 'app:cron', 's2', 's4'], ['s4'], todoOf)
    expect(entries.map((entry) => (entry.type === 'tab' ? entry.id : entry.todoId))).toEqual(['app:cron', 's4', 'PLT-214'])
  })

  it('groups two Todos separately, each at its own first member', () => {
    const s5 = 's5'
    const twoTodos: TabGroupInputs = { ...inputs, sessionTodo: (id) => (id === s5 ? 'SUP-79' : inputs.sessionTodo(id)) }
    const entries = groupStripTabs(['s3', 's1', s5, 's2'], [], (id) => todoOfTab(id, twoTodos))
    expect(entries).toEqual<StripEntry[]>([
      { type: 'group', todoId: 'SUP-79', head: null, members: ['s3', s5] },
      { type: 'group', todoId: 'PLT-214', head: null, members: ['s1', 's2'] },
    ])
  })

  it('flattens to the order the strip draws, every tab once', () => {
    const tabs = ['s4', 's1', todoTabId('PLT-214'), 's3', 's2']
    expect(displayOrder(groupStripTabs(tabs, [], todoOf))).toEqual(['s4', todoTabId('PLT-214'), 's1', 's2', 's3'])
  })
})

describe('storedSlot: a slot in the drawn order, as an index in the stored one', () => {
  const stored = ['s4', 's1', 's3', 's2']
  const display = ['s4', 's1', 's2', 's3']

  it('puts a moved tab before the tab it was dropped in front of', () => {
    // s3 dragged to the front of the drawn strip lands before s4.
    expect(storedSlot(display, stored, 's3', 0)).toBe(0)
    // s4 dragged to sit between s1 and s2 (drawn index 1 once s4 is out) lands before s2 in the stored order.
    expect(storedSlot(display, stored, 's4', 1)).toBe(2)
  })

  it('puts a tab dropped past the last drawn tab at the stored end', () => {
    expect(storedSlot(display, stored, 's1', 3)).toBe(3)
    expect(storedSlot(display, stored, 'new', 4)).toBe(4)
  })

  it('treats a run as one block to a tab from outside it: dropped before its head, it goes before the run', () => {
    // Stored: p1 (PLT-214), q, the Todo tab, p2 (PLT-214). Drawn: the PLT-214 run first, then q.
    const storedTabs = ['s1', 's4', todoTabId('PLT-214'), 's2']
    const entries = groupStripTabs(storedTabs, [], todoOf)
    const drawn = displayOrder(entries)
    expect(drawn).toEqual([todoTabId('PLT-214'), 's1', 's2', 's4'])
    expect(storedSlot(drawn, storedTabs, 's4', 0, runsOf(entries))).toBe(0)
    // Dropped inside the run, it still lands before it: a run is never split.
    expect(storedSlot(drawn, storedTabs, 's4', 2, runsOf(entries))).toBe(0)
    // A member moved within its own run goes before the member it was dropped on.
    expect(storedSlot(drawn, storedTabs, 's2', 1, runsOf(entries))).toBe(0)
  })

  it('reads a tab coming in from elsewhere against the strip as it stands', () => {
    expect(storedSlot(display, stored, 'new', 2)).toBe(3)
  })
})
