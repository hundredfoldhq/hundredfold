import { describe, expect, it } from 'vitest'
import type { Session } from '@/components/chat/session-signals'
import { flattenSessionForest } from '@/components/chat/session-tree'
import { isSessionWorking, rootAncestorId, sessionFamily, subtreeIds, withOwnReads } from '../session-family'

const s = (id: string, parentSessionId?: string | null, extra: Partial<Session> = {}): Session => ({ id, parentSessionId, ...extra })

/* principal
 * ├─ lead ── dev ── qa
 * └─ lead2
 * unrelated */
const list = [s('principal'), s('lead', 'principal'), s('dev', 'lead'), s('qa', 'dev'), s('lead2', 'principal'), s('unrelated')]
const ids = (roots: ReturnType<typeof sessionFamily>['roots']) => flattenSessionForest(roots, new Set()).map(({ node, depth }) => `${depth}:${node.session.id}`)

describe('sessionFamily', () => {
  it('whole: the tree under the top-most ancestor, with the chat placed in it', () => {
    const family = sessionFamily(list, 'dev', 'whole')
    expect(family.members).toHaveLength(5)
    const rows = ids(family.roots)
    expect(rows).toHaveLength(5)
    expect(rows).toContain('0:principal')
    expect(rows).toContain('1:lead')
    expect(rows).toContain('2:dev')
    expect(rows).toContain('3:qa')
    expect(rows).not.toContain('0:unrelated')
  })

  it('children: only the chat and what hangs below it', () => {
    const family = sessionFamily(list, 'lead', 'children')
    expect(ids(family.roots)).toEqual(['0:lead', '1:dev', '2:qa'])
    expect(family.members).toHaveLength(3)
  })

  it('a chat with no relatives is a tree of one in either scope', () => {
    expect(ids(sessionFamily(list, 'unrelated', 'whole').roots)).toEqual(['0:unrelated'])
    expect(ids(sessionFamily(list, 'unrelated', 'children').roots)).toEqual(['0:unrelated'])
  })

  it('marks every working session in the tree, and only those', () => {
    const working = [s('principal'), s('lead', 'principal', { status: 'running' }), s('dev', 'lead', { status: 'idle' }), s('qa', 'dev', { status: 'running' })]
    expect([...sessionFamily(working, 'dev', 'whole').working].sort()).toEqual(['lead', 'qa'])
    // Cut to the chat's own subtree, the working session above it is not in the tree to be marked.
    expect([...sessionFamily(working, 'dev', 'children').working]).toEqual(['qa'])
  })

  it('treats a session whose parent is not loaded as the top of its tree', () => {
    const family = sessionFamily([s('child', 'archived-parent'), s('grandchild', 'child')], 'grandchild', 'whole')
    expect(ids(family.roots)).toEqual(['0:child', '1:grandchild'])
  })

  it('survives a parent loop, drawing each session once', () => {
    const loop = [s('a', 'b'), s('b', 'a'), s('c', 'b')]
    const family = sessionFamily(loop, 'c', 'whole')
    expect(family.members).toHaveLength(3)
    expect(ids(family.roots).map((row) => row.split(':')[1]).sort()).toEqual(['a', 'b', 'c'])
  })

  it('has nothing to draw for a chat the list does not hold', () => {
    expect(sessionFamily(list, 'missing', 'whole')).toEqual({ roots: [], members: [], working: new Set() })
  })
})

describe('isSessionWorking', () => {
  it('is a live turn, not a wait on work delegated below the session', () => {
    expect(isSessionWorking(s('a', null, { status: 'running' }))).toBe(true)
    expect(isSessionWorking(s('a', null, { status: 'idle' }))).toBe(false)
    expect(isSessionWorking(s('a', null, { status: 'idle', delegatedActivity: { activeSessions: 1, employees: [] } }))).toBe(false)
  })
})

describe('rootAncestorId and subtreeIds', () => {
  it('walk up and down without looping', () => {
    const byId = new Map(list.map((session) => [session.id, session]))
    expect(rootAncestorId(byId, 'qa')).toBe('principal')
    expect(rootAncestorId(byId, 'unrelated')).toBe('unrelated')
    const loop = new Map([s('a', 'b'), s('b', 'a')].map((session) => [session.id, session]))
    expect(['a', 'b']).toContain(rootAncestorId(loop, 'a'))
    expect([...subtreeIds(list, 'lead')].sort()).toEqual(['dev', 'lead', 'qa'])
    expect([...subtreeIds([s('a', 'a')], 'a')]).toEqual(['a'])
  })
})

describe('withOwnReads', () => {
  const reads = (extra: Partial<Parameters<typeof withOwnReads>[2]> = {}) => ({ children: [], view: null, strays: [], ...extra })
  const detachedFrom = (childSessionId: string) => ({ childSessionId, createdAt: '2026-01-02T03:04:05Z', createdBy: 'operator', suppressed: 2 })
  const at = (sessions: Session[], id: string) => sessions.find((session) => session.id === id)

  it('adds a child the loaded list does not hold, once, and keeps one it does as the list has it', () => {
    const loaded = [s('chat'), s('known', 'chat', { status: 'running' })]
    const children = [s('known', 'chat', { status: 'idle' }), s('old', 'chat', { archivedAt: '2026-01-01T00:00:00Z' })]
    const merged = withOwnReads(loaded, 'chat', reads({ children }))
    expect(merged.map((session) => session.id)).toEqual(['chat', 'known', 'old'])
    expect(at(merged, 'known')?.status).toBe('running')
    expect(at(merged, 'old')?.archivedAt).toBeTruthy()
  })

  it("takes the detach state from the chat's own reads, since a row past the list's first page is as it was when loaded", () => {
    const parentDetached = { parentSessionId: 'chat', createdAt: '2026-01-02T03:04:05Z' }
    const merged = withOwnReads([s('chat'), s('child', 'chat', { parentDetached: null })], 'chat', reads({
      children: [s('child', 'chat', { parentDetached })],
      view: { detachments: [detachedFrom('child')], parentDetached: null },
    }))
    expect(at(merged, 'child')?.parentDetached).toEqual(parentDetached)
    expect(at(merged, 'chat')?.detachments).toHaveLength(1)
  })

  it('places a session it detached from that hangs under another one beneath the chat, whether or not it was loaded', () => {
    const view = { detachments: [detachedFrom('elsewhere'), detachedFrom('unloaded')], parentDetached: null }
    const merged = withOwnReads([s('chat'), s('other'), s('elsewhere', 'other')], 'chat', reads({ view, strays: [s('unloaded', 'gone')] }))
    expect(ids(sessionFamily(merged, 'chat', 'children').roots)).toEqual(['0:chat', '1:elsewhere', '1:unloaded'])
  })

  it('leaves a grandchild it detached from where it sits', () => {
    const view = { detachments: [detachedFrom('grandchild')], parentDetached: null }
    const merged = withOwnReads([s('chat'), s('child', 'chat'), s('grandchild', 'child')], 'chat', reads({ view }))
    expect(ids(sessionFamily(merged, 'chat', 'children').roots)).toEqual(['0:chat', '1:child', '2:grandchild'])
  })
})
