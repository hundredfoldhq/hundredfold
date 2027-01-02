import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { TodoActivityBurst } from '../todo-activity-burst'
import type { ChatBlock } from '@/lib/blocks'

function todo(todoId: string, title: string, status: string, parentId?: string): ChatBlock {
  return {
    id: `todo:${todoId}`,
    type: 'todo-activity',
    version: 1,
    status: 'queued',
    title,
    payload: { todoId, status, rootId: 'JIN-1', ...(parentId ? { parentId } : {}) },
  }
}

describe('TodoActivityBurst', () => {
  it("says each sub-task's state in the name of the row that opens it", () => {
    render(
      <MemoryRouter>
        <TodoActivityBurst
          blocks={[
            todo('JIN-1', 'Prepare release', 'executing'),
            todo('JIN-2', 'Build artifacts', 'executing', 'JIN-1'),
            todo('JIN-3', 'Verify artifacts', 'blocked', 'JIN-1'),
            todo('JIN-4', 'Tag release', 'done', 'JIN-1'),
          ]}
        />
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: 'Open Build artifacts sub-Todo, In progress' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Verify artifacts sub-Todo, Blocked' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open Tag release sub-Todo, Done' })).toBeTruthy()
  })
})
