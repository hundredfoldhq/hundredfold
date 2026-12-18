import { describe, expect, it } from 'vitest'
import { DetachError } from '@/lib/session-detach-api'
import type { Session } from '../session-signals'
import { detachedSentence, detachRefusal, detachStates } from '../session-detach-state'

const AT = '2026-01-02T03:04:05Z'
const s = (id: string, parentSessionId?: string | null, extra: Partial<Session> = {}): Session => ({ id, parentSessionId, title: `Title ${id}`, ...extra })
const row = (childSessionId: string, suppressed = 0) => ({ childSessionId, createdAt: AT, createdBy: 'operator', suppressed })

describe('detachStates', () => {
  it('has an entry for each session that reports to another, and none for one that does not', () => {
    const states = detachStates([s('root'), s('blank', '  '), s('self', 'self'), s('child', 'root')])
    expect([...states.keys()]).toEqual(['child'])
    expect(states.get('child')).toMatchObject({ parentId: 'root', direct: true, detached: null })
  })

  it("reads the missed count off the parent's row, and says it is not known when that row is not loaded", () => {
    const child = s('child', 'root', { parentDetached: { parentSessionId: 'root', createdAt: AT } })
    expect(detachStates([s('root', null, { detachments: [row('child', 4)] }), child]).get('child')?.detached).toEqual({ at: AT, missed: 4 })
    expect(detachStates([child]).get('child')?.detached).toEqual({ at: AT, missed: null })
  })

  it('re-attaches to the session it reports to, which is not always the one that spawned it', () => {
    const child = s('child', 'spawner', { parentDetached: { parentSessionId: 'delegator', createdAt: AT } })
    expect(detachStates([s('spawner'), s('delegator'), child]).get('child')).toMatchObject({ parentId: 'delegator', direct: true })
  })

  it('tells of the direct parent first when one further up detached as well', () => {
    const sessions = [s('top', null, { detachments: [row('child', 9)] }), s('mid', 'top', { detachments: [row('child', 1)] }), s('child', 'mid')]
    expect(detachStates(sessions).get('child')).toMatchObject({ parentId: 'mid', direct: true, detached: { missed: 1 } })
    expect(detachStates([sessions[0], s('mid', 'top'), sessions[2]]).get('child')).toMatchObject({ parentId: 'top', direct: false, parentLabel: 'Title top' })
  })

  it('reads a gateway that predates the fields as nothing detached', () => {
    expect(detachStates([s('root'), s('child', 'root', { parentDetached: undefined })]).get('child')?.detached).toBeNull()
  })
})

describe('what is said of it', () => {
  it('leaves out a count of none or one that is not known', () => {
    for (const missed of [0, null]) expect(detachedSentence({ parentLabel: 'its parent', detached: { at: AT, missed } })).toMatch(/^Detached [^.]+\.$/)
  })

  it('words each refusal for the person who asked', () => {
    expect(detachRefusal(new DetachError(409, 'server words', ['TSK-1']), true)).toBe("Can't detach: its parent is waiting on TSK-1 and would never hear it finish.")
    expect(detachRefusal(new DetachError(409, 'server words', ['TSK-1', 'TSK-2', 'TSK-3']), true)).toContain('TSK-1, TSK-2 and TSK-3')
    expect(detachRefusal(new DetachError(404, 'Session 0000 is not a child of 1111'), false)).toBe("Can't re-attach: it no longer reports to its parent.")
    expect(detachRefusal(new DetachError(403, 'Only the operator can.'), true)).toBe("Can't detach: Only the operator can.")
    expect(detachRefusal('?', true)).toBe("Can't detach: the request failed")
  })
})
