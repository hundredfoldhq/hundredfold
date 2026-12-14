import { describe, expect, it } from 'vitest'
import { consoleParentChat } from '../console-parent-chat'

const base = { frontIsDoc: false, onComposerPane: false, frontTabId: 'chat-a', focusedSessionId: 'chat-a', selectedId: 'chat-b' }

describe('consoleParentChat', () => {
  it('is the focused chat when a chat is in front', () => {
    expect(consoleParentChat(base)).toBe('chat-a')
  })
  it('falls back to the route selection when no pane is focused', () => {
    expect(consoleParentChat({ ...base, focusedSessionId: null })).toBe('chat-b')
  })
  it('is none when a Todos page is in front', () => {
    expect(consoleParentChat({ ...base, frontIsDoc: true })).toBeNull()
  })
  it('is none when a new-chat composer is in front', () => {
    expect(consoleParentChat({ ...base, onComposerPane: true })).toBeNull()
  })
  it('is none when a new chat\'s tab is in front on a desktop layout', () => {
    expect(consoleParentChat({ ...base, frontTabId: 'new:n=1' })).toBeNull()
  })
  it('is none when a page tab (a Todo, a file) is in front on a desktop layout', () => {
    expect(consoleParentChat({ ...base, frontTabId: 'todo:ACM-1' })).toBeNull()
    expect(consoleParentChat({ ...base, frontTabId: 'todos:' })).toBeNull()
  })
  it('is none with no chat at all', () => {
    expect(consoleParentChat({ ...base, focusedSessionId: undefined, selectedId: undefined })).toBeNull()
  })
})
