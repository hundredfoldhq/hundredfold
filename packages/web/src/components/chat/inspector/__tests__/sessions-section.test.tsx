import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SessionOpenContext } from '@/components/chat/file-open-context'
import type { Session } from '@/components/chat/session-signals'
import { SESSIONS_SCOPE_KEY, SessionsSection } from '../sessions-section'

const loaded = vi.hoisted(() => ({ sessions: [] as Session[] }))
vi.mock('@/hooks/use-sessions', () => ({ useSessions: () => ({ data: loaded.sessions }) }))
vi.mock('@/hooks/use-employees', () => ({ useOrg: () => ({ data: { employees: [{ name: 'dev', displayName: 'Senior Developer' }, { name: 'qa', displayName: 'Senior QA' }] } }) }))

const s = (id: string, parentSessionId: string | null, extra: Partial<Session> = {}): Session => ({ id, parentSessionId, title: `Title ${id}`, status: 'idle', ...extra })
const open = vi.fn()

function renderSection(current = 'dev1') {
  return render(
    <MemoryRouter>
      <SessionOpenContext.Provider value={open}>
        <SessionsSection sessionId={current} reveal={null} variant="desktop" />
      </SessionOpenContext.Provider>
    </MemoryRouter>,
  )
}
const rowIds = () => [...document.querySelectorAll('[data-session-row]')].map((row) => row.getAttribute('data-session-row'))

beforeEach(() => {
  localStorage.clear()
  open.mockClear()
  loaded.sessions = [
    s('root', null, { employee: 'coo' }),
    s('dev1', 'root', { employee: 'dev' }),
    s('qa1', 'dev1', { employee: 'qa' }),
    s('dev2', 'root', { employee: 'dev' }),
  ]
})

describe('the Sessions section', () => {
  it('draws the whole tree the chat sits in, by default, and marks the chat itself', () => {
    renderSection()
    expect(rowIds().sort()).toEqual(['dev1', 'dev2', 'qa1', 'root'])
    expect(document.querySelector('[data-session-row="dev1"] a')?.getAttribute('aria-current')).toBe('true')
    expect(document.querySelector('[data-session-row="dev2"] a')?.getAttribute('aria-current')).toBeNull()
    expect(screen.getByRole('radio', { name: 'Whole tree' }).getAttribute('aria-checked')).toBe('true')
  })

  it('switches to the chat and its children only, and keeps the choice', () => {
    const first = renderSection()
    fireEvent.click(screen.getByRole('radio', { name: 'Children only' }))
    expect(rowIds().sort()).toEqual(['dev1', 'qa1'])
    expect(localStorage.getItem(SESSIONS_SCOPE_KEY)).toBe('children')
    first.unmount()
    renderSection()
    expect(screen.getByRole('radio', { name: 'Children only' }).getAttribute('aria-checked')).toBe('true')
    expect(rowIds().sort()).toEqual(['dev1', 'qa1'])
    fireEvent.click(screen.getByRole('radio', { name: 'Whole tree' }))
    expect(rowIds()).toHaveLength(4)
  })

  it('shows a working session where it sits, with the way down to it from the top, and counts them', () => {
    loaded.sessions = loaded.sessions.map((session) => (session.id === 'qa1' ? { ...session, status: 'running' } : session))
    renderSection('dev2')
    const working = document.querySelector('[data-session-working]')
    expect(working?.getAttribute('data-session-row')).toBe('qa1')
    expect(document.querySelectorAll('[data-session-working]')).toHaveLength(1)
    // Its ancestors are on screen: the tree does not fold.
    expect(rowIds()).toEqual(expect.arrayContaining(['root', 'dev1', 'qa1']))
    expect(within(working as HTMLElement).getByText('working')).toBeTruthy()
    expect(screen.getByText('1 working')).toBeTruthy()
  })

  it('shows no count while nothing is working', () => {
    renderSection()
    expect(document.querySelector('[data-sessions-working-count]')).toBeNull()
  })

  it('opens a session in the chat tab system, not as a page load', () => {
    renderSection()
    const link = within(document.querySelector('[data-session-row="qa1"]') as HTMLElement).getByRole('link')
    expect(link.getAttribute('href')).toContain('qa1')
    fireEvent.click(link)
    expect(open).toHaveBeenCalledWith('qa1')
  })

  it('places a chat the loaded list does not hold from its own record', () => {
    loaded.sessions = []
    render(
      <MemoryRouter>
        <SessionsSection sessionId="solo" current={s('solo', null, { employee: 'dev' })} reveal={null} variant="desktop" />
      </MemoryRouter>,
    )
    expect(rowIds()).toEqual(['solo'])
  })

  it('says so when the chat is nowhere in the list', () => {
    loaded.sessions = []
    renderSection('solo')
    expect(screen.getByText(/not in the loaded session list/)).toBeTruthy()
  })
})
