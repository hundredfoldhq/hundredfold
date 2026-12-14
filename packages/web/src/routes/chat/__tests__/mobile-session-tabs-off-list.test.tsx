import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { ApiError } from '@/lib/api'
import { usePhoneStrip } from '../use-mobile-session-tabs'
import { stripLayout } from './phone-strip-support'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSession, getSessionMessages: () => new Promise(() => {}) } }
})

const noop = () => {}
const subscribe = () => noop

/** The list carries only `a`: the other tabs' chats are archived, deleted, or past the loaded pages. */
const listed = [{ id: 'a', title: 'Release plan', employee: 'builder' }]

let shown: string[] = []

function Strip() {
  const [ids, setIds] = useState(['a', 'archived', 'deleted'])
  shown = ids
  const strip = usePhoneStrip({
    enabled: true,
    layout: stripLayout(ids, 'a'),
    frontId: 'a',
    sessions: listed,
    subscribe,
    connectionSeq: 0,
    onSelect: noop,
    onClose: noop,
    dropChat: (id) => setIds((current) => current.filter((tab) => tab !== id)),
  })
  return <div>{strip}</div>
}

describe('the phone tab strip and chats the session list does not carry', () => {
  beforeEach(() => {
    getSession.mockReset()
  })

  it('keeps an archived chat\'s tab, titled from its lookup, and takes a deleted chat\'s out of the layout', async () => {
    getSession.mockImplementation((id: string) => (
      id === 'archived'
        ? Promise.resolve({ id, title: 'Old work', archivedAt: '2026-10-20T00:00:00.000Z' })
        : Promise.reject(new ApiError(404, 'not found'))
    ))

    const { container } = render(<Strip />)

    await waitFor(() => expect(shown).toEqual(['a', 'archived']))
    await waitFor(() => expect(screen.getByText('Old work')).toBeTruthy())
    expect(container.querySelectorAll('[data-mobile-session-tab]')).toHaveLength(2)
  })
})
