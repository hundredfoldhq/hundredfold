import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { ReactNode } from 'react'
import { TodoOpenContext } from '@/components/chat/file-open-context'
import { SessionTodoLinks } from '../session-todo-links'
import { pendingInspectorReveal, resetInspectorStoreForTest } from '../inspector-store'
import { inspectorQueryKey, type SessionInspectorWire } from '../inspector-api'

/** FR-054 / T406: the chat header links the session's main Todo, then its others, with a "+N" overflow. */

const openTodo = vi.fn(() => true)

function seeded(todos: SessionInspectorWire['todos']) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(inspectorQueryKey('S1'), {
    sessionId: 'S1', todos,
    engine: { engine: 'claude', model: null, effort: null, fallback: null, profile: null },
    attachments: [], skills: [], mcpServers: [], spendUsd: null, scheduledSends: null,
  } satisfies SessionInspectorWire)
  return (node: ReactNode) => render(
    <QueryClientProvider client={client}><MemoryRouter><TodoOpenContext.Provider value={openTodo}>{node}</TodoOpenContext.Provider></MemoryRouter></QueryClientProvider>,
  )
}

const todo = (id: string) => ({ id, title: `title of ${id}`, status: 'executing' })

beforeEach(() => {
  resetInspectorStoreForTest()
  openTodo.mockClear()
})

describe('the header Todo links', () => {
  it('puts the main Todo first and folds the rest into +N', () => {
    seeded({ main: todo('OPS-1'), others: [todo('OPS-2'), todo('OPS-3'), todo('OPS-4')] })(<SessionTodoLinks sessionId="S1" shown={2} />)
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['OPS-1', 'OPS-2'])
    expect(screen.getByRole('link', { name: 'OPS-1' }).getAttribute('title')).toMatch(/^Main Todo OPS-1/)
    fireEvent.click(screen.getByRole('button', { name: '2 more Todos' }))
    expect(pendingInspectorReveal('S1')?.section).toBe('todos')
  })

  it('leads with the others when there is no main Todo, and has no overflow when all fit', () => {
    seeded({ main: null, others: [todo('OPS-7')] })(<SessionTodoLinks sessionId="S1" />)
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['OPS-7'])
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens a Todo as a tab beside the chat', () => {
    seeded({ main: todo('OPS-1'), others: [] })(<SessionTodoLinks sessionId="S1" />)
    fireEvent.click(screen.getByRole('link', { name: 'OPS-1' }))
    expect(openTodo).toHaveBeenCalledWith('OPS-1', 'S1')
  })

  it('renders nothing for a chat with no Todos', () => {
    const { container } = seeded({ main: null, others: [] })(<SessionTodoLinks sessionId="S1" />)
    expect(container.querySelector('[data-session-todo-links]')).toBeNull()
  })

  it('renders nothing where the page has no data layer', () => {
    const { container } = render(<MemoryRouter><SessionTodoLinks sessionId="S1" /></MemoryRouter>)
    expect(container.innerHTML).toBe('')
  })

  it('renders nothing for a header showing another kind of tab, and asks for nothing', () => {
    const { container } = seeded({ main: todo('OPS-1'), others: [] })(<SessionTodoLinks sessionId="todos:" />)
    expect(container.querySelector('[data-session-todo-links]')).toBeNull()
  })

  it('draws the phone header\'s smaller chips', () => {
    seeded({ main: todo('OPS-1'), others: [todo('OPS-2')] })(<SessionTodoLinks sessionId="S1" size="sm" />)
    expect(screen.getByRole('link', { name: 'OPS-1' }).className).toContain('h-5')
    expect(screen.getByRole('button', { name: '1 more Todo' }).className).toContain('h-5')
  })
})
