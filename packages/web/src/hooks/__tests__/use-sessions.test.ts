import { describe, it, expect } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { mergeSessionsResponse, patchRenamedSession, patchSessionBackgroundActivity, patchStoppedSession } from '../use-sessions'
import { queryKeys } from '@/lib/query-keys'
import type { SessionsResponse } from '@/lib/api'

const session = (id: string, extra: Record<string, unknown> = {}) => ({ id, ...extra })

const resp = (
  sessions: Record<string, unknown>[],
  counts: Record<string, number> = {},
  perGroup = 8,
): SessionsResponse => ({ sessions, counts, perGroup })

describe('mergeSessionsResponse', () => {
  it('returns fresh as-is when there is no prior cache', () => {
    const fresh = resp([session('a'), session('b')])
    expect(mergeSessionsResponse(undefined, fresh)).toBe(fresh)
  })

  it('returns fresh as-is when prior cache is empty', () => {
    const fresh = resp([session('a')])
    expect(mergeSessionsResponse(resp([]), fresh)).toBe(fresh)
  })

  it('preserves previously-loaded extras not present in the fresh top-N', () => {
    // Simulates "load more" having paged in older sessions, then a refetch that
    // only returns the bounded top-N.
    const old = resp([session('a'), session('b'), session('c'), session('d')])
    const fresh = resp([session('a'), session('b')])
    const merged = mergeSessionsResponse(old, fresh)
    expect(merged.sessions.map((s) => s.id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('lets fresh rows win for ids present in both (newest status/activity)', () => {
    const old = resp([session('a', { status: 'idle' }), session('z', { status: 'idle' })])
    const fresh = resp([session('a', { status: 'running' })])
    const merged = mergeSessionsResponse(old, fresh)
    const a = merged.sessions.find((s) => s.id === 'a')
    expect(a?.status).toBe('running')
    // The extra-only session is preserved.
    expect(merged.sessions.find((s) => s.id === 'z')).toBeTruthy()
  })

  it('carries counts and perGroup from the fresh payload', () => {
    const old = resp([session('a')], { __direct__: 50 }, 8)
    const fresh = resp([session('a')], { __direct__: 51 }, 8)
    const merged = mergeSessionsResponse(old, fresh)
    expect(merged.counts.__direct__).toBe(51)
    expect(merged.perGroup).toBe(8)
  })

  it('does not duplicate ids that appear in both payloads', () => {
    const old = resp([session('a'), session('b')])
    const fresh = resp([session('a'), session('b')])
    const merged = mergeSessionsResponse(old, fresh)
    expect(merged.sessions.map((s) => s.id)).toEqual(['a', 'b'])
  })
})

describe('patchSessionBackgroundActivity', () => {
  const activity = { activeStreams: 2, lastActivityAt: '2026-06-10T00:00:00Z' }

  it('patches only the targeted row, in place, without a refetch', () => {
    const qc = new QueryClient()
    qc.setQueryData(queryKeys.sessions.all, resp([session('a'), session('b')]))

    patchSessionBackgroundActivity(qc, 'a', activity)

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.find((s) => s.id === 'a')?.backgroundActivity).toEqual(activity)
    expect(data.sessions.find((s) => s.id === 'b')?.backgroundActivity).toBeUndefined()
  })

  it('marks the row transport as running while background activity is active', () => {
    const qc = new QueryClient()
    qc.setQueryData(queryKeys.sessions.all, resp([session('a', { status: 'idle', transportState: 'idle' })]))

    patchSessionBackgroundActivity(qc, 'a', activity)

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.find((s) => s.id === 'a')?.transportState).toBe('running')
  })

  it('keeps the transport of a waiting session running, and leaves its status alone', () => {
    const qc = new QueryClient()
    qc.setQueryData(queryKeys.sessions.all, resp([session('a', { status: 'waiting', transportState: 'running' })]))

    patchSessionBackgroundActivity(qc, 'a', null)

    const row = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!.sessions.find((s) => s.id === 'a')
    expect(row?.status).toBe('waiting')
    expect(row?.transportState).toBe('running')
  })

  it('clears the row on the null (cleared) event', () => {
    const qc = new QueryClient()
    qc.setQueryData(
      queryKeys.sessions.all,
      resp([session('a', { status: 'idle', transportState: 'running', backgroundActivity: activity })]),
    )

    patchSessionBackgroundActivity(qc, 'a', null)

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.find((s) => s.id === 'a')?.backgroundActivity).toBeNull()
    expect(data.sessions.find((s) => s.id === 'a')?.transportState).toBe('idle')
  })

  it('uses server-provided transport state on background clear events', () => {
    const qc = new QueryClient()
    qc.setQueryData(
      queryKeys.sessions.all,
      resp([session('a', { status: 'idle', transportState: 'running', backgroundActivity: activity })]),
    )

    patchSessionBackgroundActivity(qc, 'a', null, 'running')

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.find((s) => s.id === 'a')?.backgroundActivity).toBeNull()
    expect(data.sessions.find((s) => s.id === 'a')?.transportState).toBe('running')
  })

  it('follows the status the gateway reports while background sub-agents work, and after', () => {
    const qc = new QueryClient()
    qc.setQueryData(queryKeys.sessions.all, resp([session('a', { status: 'idle', transportState: 'idle' })]))
    const subagents = { activeStreams: 0, activeAgents: 0, backgroundAgents: 1, lastActivityAt: '2026-06-10T00:00:00Z' }

    patchSessionBackgroundActivity(qc, 'a', subagents, 'running', 'running')
    const row = () => qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!.sessions.find((s) => s.id === 'a')
    expect(row()).toMatchObject({ status: 'running', transportState: 'running' })

    patchSessionBackgroundActivity(qc, 'a', { ...subagents, backgroundAgents: 0 }, 'idle', 'idle')
    expect(row()).toMatchObject({ status: 'idle', transportState: 'idle' })
  })

  it('is a no-op (same object) when the session is not in the cache', () => {
    const qc = new QueryClient()
    const initial = resp([session('a')])
    qc.setQueryData(queryKeys.sessions.all, initial)

    patchSessionBackgroundActivity(qc, 'missing', activity)

    expect(qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)).toBe(initial)
  })

  it('does nothing when the cache is empty', () => {
    const qc = new QueryClient()
    patchSessionBackgroundActivity(qc, 'a', activity)
    expect(qc.getQueryData(queryKeys.sessions.all)).toBeUndefined()
  })
})

describe('patchStoppedSession', () => {
  it('moves only the stopped row out of the running state immediately', () => {
    const qc = new QueryClient()
    qc.setQueryData(
      queryKeys.sessions.all,
      resp([
        session('running', { status: 'running', transportState: 'running' }),
        session('other', { status: 'running', transportState: 'running' }),
      ]),
    )

    patchStoppedSession(qc, 'running')

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.find((s) => s.id === 'running')).toMatchObject({
      status: 'interrupted',
      transportState: 'interrupted',
    })
    expect(data.sessions.find((s) => s.id === 'other')).toMatchObject({
      status: 'running',
      transportState: 'running',
    })
  })
})

describe('patchRenamedSession', () => {
  it('retitles only the renamed row immediately', () => {
    const qc = new QueryClient()
    qc.setQueryData(queryKeys.sessions.all, resp([session('a', { title: 'Old' }), session('b', { title: 'Other' })]))

    patchRenamedSession(qc, 'a', 'New')

    const data = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)!
    expect(data.sessions.map((s) => s.title)).toEqual(['New', 'Other'])
  })

  it('retitles the row in the pinned sessions too, which may be on no loaded page', () => {
    const qc = new QueryClient()
    qc.setQueryData([...queryKeys.pins, 'sessions'], [session('a', { title: 'Old' }), session('b', { title: 'Other' })])

    patchRenamedSession(qc, 'a', 'New')

    expect(qc.getQueryData<Record<string, unknown>[]>([...queryKeys.pins, 'sessions'])!.map((s) => s.title)).toEqual(['New', 'Other'])
  })

  it('leaves an unloaded list and an unknown id alone', () => {
    const qc = new QueryClient()
    patchRenamedSession(qc, 'a', 'New')
    expect(qc.getQueryData([...queryKeys.pins, 'sessions'])).toBeUndefined()
    expect(qc.getQueryData(queryKeys.sessions.all)).toBeUndefined()
    const loaded = resp([session('a', { title: 'Old' })])
    qc.setQueryData(queryKeys.sessions.all, loaded)
    patchRenamedSession(qc, 'zzz', 'New')
    expect(qc.getQueryData(queryKeys.sessions.all)).toBe(loaded)
  })
})
