import { describe, expect, it } from 'vitest'
import type { Session } from '@/components/chat/session-signals'
import { flattenSessionForest } from '@/components/chat/session-tree'
import { isSessionWorking, rootAncestorId, sessionFamily, subtreeIds } from '../session-family'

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
    expect(family.size).toBe(5)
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
    expect(family.size).toBe(3)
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
    expect(family.size).toBe(3)
    expect(ids(family.roots).map((row) => row.split(':')[1]).sort()).toEqual(['a', 'b', 'c'])
  })

  it('has nothing to draw for a chat the list does not hold', () => {
    expect(sessionFamily(list, 'missing', 'whole')).toEqual({ roots: [], working: new Set(), size: 0 })
  })
})

describe('isSessionWorking', () => {
  it('is a live turn, or background work the gateway still reports', () => {
    expect(isSessionWorking(s('a', null, { status: 'running' }))).toBe(true)
    expect(isSessionWorking(s('a', null, { status: 'idle', delegatedActivity: { activeSessions: 1, employees: [] } }))).toBe(true)
    expect(isSessionWorking(s('a', null, { status: 'idle' }))).toBe(false)
    expect(isSessionWorking(s('a', null, { status: 'error', delegatedActivity: { activeSessions: 1, employees: [] } }))).toBe(false)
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
