import { describe, expect, it } from 'vitest'
import {
  EMPTY_WORKSPACE_STORAGE_KEY,
  isEmptyLayout,
  loadsEmptyWorkspace,
  loneComposerTabId,
  readEmptyWorkspace,
  writeEmptyWorkspace,
} from '../empty-workspace'
import { closeSession, createSplitLayout, emptySplitLayout, groupsOf, openNewChatTab, openStandaloneTab } from '../split-layout'
import { newChatTabId } from '../tab-kind'

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(initial))
  return {
    get length() { return store.size },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    removeItem: (key) => { store.delete(key) },
    setItem: (key, value) => { store.set(key, value) },
  }
}

const throwing = (): Storage => ({
  get length() { return 0 },
  clear: () => {},
  getItem: () => { throw new Error('denied') },
  key: () => null,
  removeItem: () => { throw new Error('denied') },
  setItem: () => { throw new Error('denied') },
})

describe('the empty workspace mark', () => {
  it('reads as absent until it is set, and set until it is cleared', () => {
    const storage = memoryStorage()
    expect(readEmptyWorkspace(storage)).toBe(false)
    writeEmptyWorkspace(storage, true)
    expect(storage.getItem(EMPTY_WORKSPACE_STORAGE_KEY)).toBe('1')
    expect(readEmptyWorkspace(storage)).toBe(true)
    writeEmptyWorkspace(storage, false)
    expect(storage.getItem(EMPTY_WORKSPACE_STORAGE_KEY)).toBeNull()
    expect(readEmptyWorkspace(storage)).toBe(false)
  })

  it('reads only the value it writes', () => {
    expect(readEmptyWorkspace(memoryStorage({ [EMPTY_WORKSPACE_STORAGE_KEY]: 'true' }))).toBe(false)
  })

  it('treats no storage, and storage that refuses, as an absent mark rather than an error', () => {
    expect(readEmptyWorkspace(null)).toBe(false)
    expect(readEmptyWorkspace(throwing())).toBe(false)
    expect(() => writeEmptyWorkspace(null, true)).not.toThrow()
    expect(() => writeEmptyWorkspace(throwing(), true)).not.toThrow()
    expect(() => writeEmptyWorkspace(throwing(), false)).not.toThrow()
  })
})

describe('what loads as the empty workspace', () => {
  const marked = () => memoryStorage({ [EMPTY_WORKSPACE_STORAGE_KEY]: '1' })

  it('is a wide window on a bare address with the mark set', () => {
    expect(loadsEmptyWorkspace('', marked(), 1440)).toBe(true)
  })

  it('is not a window narrower than the tab layout: a phone\'s chat list is its own empty state', () => {
    expect(loadsEmptyWorkspace('', marked(), 1023)).toBe(false)
    expect(loadsEmptyWorkspace('', marked(), 1024)).toBe(true)
  })

  it('is not an address that names a chat', () => {
    expect(loadsEmptyWorkspace('?session=abc', marked(), 1440)).toBe(false)
  })

  it('is not without the mark', () => {
    expect(loadsEmptyWorkspace('', memoryStorage(), 1440)).toBe(false)
    expect(loadsEmptyWorkspace('', null, 1440)).toBe(false)
  })
})

describe('an emptied layout', () => {
  it('is the layout with no pane at all', () => {
    expect(isEmptyLayout(emptySplitLayout())).toBe(true)
    expect(isEmptyLayout(createSplitLayout(['a'], 'a'))).toBe(false)
  })

  it('is what closing the last tab of the last pane leaves', () => {
    expect(isEmptyLayout(closeSession(createSplitLayout(['a'], 'a'), 'a'))).toBe(true)
    expect(isEmptyLayout(closeSession(createSplitLayout(['a', 'b'], 'a'), 'a'))).toBe(false)
  })

  it('opens a new chat as the first tab when it was emptied on purpose, and changes nothing otherwise', () => {
    const empty = emptySplitLayout()
    expect(openNewChatTab(empty)).toBe(empty)
    const opened = openNewChatTab(empty, null, { fromEmpty: true })
    expect(groupsOf(opened).map((group) => group.tabs)).toEqual([[newChatTabId({ serial: empty.nextId, employee: null })]])
    expect(opened.focusedGroupId).toBe(groupsOf(opened)[0].id)
  })

  it('opens an employee\'s new chat from the empty workspace once, not once per press', () => {
    const first = openNewChatTab(emptySplitLayout(), 'writer', { fromEmpty: true })
    expect(groupsOf(openNewChatTab(first, 'writer', { fromEmpty: true })).flatMap((group) => group.tabs)).toHaveLength(1)
  })
})

describe('the lone composer', () => {
  it('is the one tab of a layout that holds a single new chat', () => {
    const layout = openNewChatTab(emptySplitLayout(), null, { fromEmpty: true })
    expect(loneComposerTabId(layout)).toBe(groupsOf(layout)[0].tabs[0])
  })

  it('is no tab of an empty layout, a chat, or any other single tab', () => {
    expect(loneComposerTabId(emptySplitLayout())).toBeNull()
    expect(loneComposerTabId(createSplitLayout(['a'], 'a'))).toBeNull()
    expect(loneComposerTabId(openStandaloneTab(emptySplitLayout(), 'todos:'))).toBeNull()
  })

  it('is no tab once the composer has company: a title bar and a strip carry the close then', () => {
    const alone = openNewChatTab(emptySplitLayout(), null, { fromEmpty: true })
    // Another tab in the same pane.
    expect(loneComposerTabId(openStandaloneTab(alone, 'todos:'))).toBeNull()
    // A second pane.
    const beside = createSplitLayout(['a', newChatTabId({ serial: 1, employee: null })], 'a')
    expect(loneComposerTabId(beside)).toBeNull()
  })
})
