import { describe, expect, it } from 'vitest'
import { emptyWorkspaceFacts } from '../use-empty-workspace'

const base = { layoutEmpty: true, hydrated: true, selectedId: null, committedId: null }

describe('what the route and the layout say about the empty workspace', () => {
  it('has nothing to report for an emptied layout on no chat', () => {
    expect(emptyWorkspaceFacts(base, null)).toEqual({ stale: false, onChosenChat: false, reopened: false })
  })

  it('holds the beat in which the route or the pane still names the chat that closed', () => {
    expect(emptyWorkspaceFacts({ ...base, selectedId: 'a' }, 'a')).toMatchObject({ stale: true, onChosenChat: false })
    expect(emptyWorkspaceFacts({ ...base, committedId: 'a' }, 'a')).toMatchObject({ stale: true, onChosenChat: false })
    expect(emptyWorkspaceFacts({ ...base, layoutEmpty: false, selectedId: 'a' }, 'a').reopened).toBe(false)
  })

  it('takes a route on any other chat for a chat that was chosen', () => {
    expect(emptyWorkspaceFacts({ ...base, selectedId: 'b' }, 'a')).toMatchObject({ onChosenChat: true, stale: false })
    expect(emptyWorkspaceFacts({ ...base, selectedId: 'b' }, null).onChosenChat).toBe(true)
  })

  it('takes a pane on no chat for a reopened workspace, once the layout has loaded', () => {
    expect(emptyWorkspaceFacts({ ...base, layoutEmpty: false }, null).reopened).toBe(true)
    expect(emptyWorkspaceFacts({ ...base, layoutEmpty: false, hydrated: false }, null).reopened).toBe(false)
    expect(emptyWorkspaceFacts({ ...base, layoutEmpty: false, committedId: 'c' }, null).reopened).toBe(false)
  })
})
