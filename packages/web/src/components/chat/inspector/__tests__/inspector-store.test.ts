import { beforeEach, describe, expect, it } from 'vitest'
import {
  INSPECTOR_STORAGE_KEY,
  INSPECTOR_STORE_MAX,
  inspectorTabOf,
  isInspectorOpen,
  pendingInspectorReveal,
  resetInspectorStoreForTest,
  revealInspectorSection,
  setInspectorOpen,
  setInspectorTab,
  toggleInspectorTab,
  takeInspectorReveal,
} from '../inspector-store'

beforeEach(() => {
  localStorage.clear()
  resetInspectorStoreForTest()
})

describe('the inspector open state (plan D18)', () => {
  it('is open for a chat with no entry', () => {
    expect(isInspectorOpen('a')).toBe(true)
  })

  it('is kept per chat, in its own key, and read back after a reload', () => {
    setInspectorOpen('a', false)
    setInspectorOpen('b', true)
    expect(JSON.parse(localStorage.getItem(INSPECTOR_STORAGE_KEY)!)).toEqual({ a: false, b: true })
    resetInspectorStoreForTest()
    expect(isInspectorOpen('a')).toBe(false)
    expect(isInspectorOpen('b')).toBe(true)
  })

  it('keeps only the most recently changed chats', () => {
    for (let i = 0; i <= INSPECTOR_STORE_MAX; i += 1) setInspectorOpen(`s${i}`, false)
    const stored = JSON.parse(localStorage.getItem(INSPECTOR_STORAGE_KEY)!)
    expect(Object.keys(stored)).toHaveLength(INSPECTOR_STORE_MAX)
    expect(stored.s0).toBeUndefined()
    expect(isInspectorOpen('s0')).toBe(true)
    // Changing an old entry again makes it the newest, so it is not the next one dropped.
    setInspectorOpen('s1', true)
    setInspectorOpen('extra', false)
    expect(Object.keys(JSON.parse(localStorage.getItem(INSPECTOR_STORAGE_KEY)!))).toContain('s1')
  })

  it('reads a stored value it cannot parse as nothing stored', () => {
    localStorage.setItem(INSPECTOR_STORAGE_KEY, '{not json')
    expect(isInspectorOpen('a')).toBe(true)
    localStorage.setItem(INSPECTOR_STORAGE_KEY, JSON.stringify({ a: 'no', b: false }))
    resetInspectorStoreForTest()
    expect(isInspectorOpen('a')).toBe(true)
    expect(isInspectorOpen('b')).toBe(false)
  })
})

describe('a request to show a section', () => {
  it('opens the inspector and is taken once', () => {
    setInspectorOpen('a', false)
    revealInspectorSection('a', 'teammates')
    expect(isInspectorOpen('a')).toBe(true)
    const reveal = pendingInspectorReveal('a')!
    expect(reveal.section).toBe('teammates')
    takeInspectorReveal('a', reveal.seq)
    expect(pendingInspectorReveal('a')).toBeNull()
  })

  it('is not taken by an older request', () => {
    revealInspectorSection('a', 'teammates')
    const first = pendingInspectorReveal('a')!
    revealInspectorSection('a', 'attachments')
    takeInspectorReveal('a', first.seq)
    expect(pendingInspectorReveal('a')?.section).toBe('attachments')
  })
})

describe('the inspector tab', () => {
  it('is Context until another is chosen, per chat', () => {
    expect(inspectorTabOf('a')).toBe('context')
    setInspectorTab('a', 'sessions')
    expect(inspectorTabOf('a')).toBe('sessions')
    expect(inspectorTabOf('b')).toBe('context')
  })

  it('follows a reveal: the Sessions section is its own tab, every other section is Context', () => {
    revealInspectorSection('a', 'sessions')
    expect(inspectorTabOf('a')).toBe('sessions')
    revealInspectorSection('a', 'todos')
    expect(inspectorTabOf('a')).toBe('context')
  })

  it('opens at a tab from the folded strip, switches from another tab, and folds on the tab already shown', () => {
    setInspectorOpen('a', false)
    toggleInspectorTab('a', 'sessions')
    expect([isInspectorOpen('a'), inspectorTabOf('a')]).toEqual([true, 'sessions'])
    toggleInspectorTab('a', 'context')
    expect([isInspectorOpen('a'), inspectorTabOf('a')]).toEqual([true, 'context'])
    toggleInspectorTab('a', 'context')
    expect(isInspectorOpen('a')).toBe(false)
  })

  it('keeps only the most recently set chats', () => {
    for (let i = 0; i <= INSPECTOR_STORE_MAX; i += 1) setInspectorTab(`s${i}`, 'sessions')
    expect(inspectorTabOf('s0')).toBe('context')
    expect(inspectorTabOf(`s${INSPECTOR_STORE_MAX}`)).toBe('sessions')
  })
})
