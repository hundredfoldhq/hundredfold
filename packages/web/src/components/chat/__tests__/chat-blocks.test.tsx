import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ChatBlockInline } from '../chat-blocks'
import type { ChatBlock } from '@/lib/blocks'

describe('ChatBlockInline', () => {
  it('renders a task-list block with status rows', () => {
    const block: ChatBlock = {
      id: 'plan',
      type: 'task-list',
      version: 1,
      title: 'Plan',
      status: 'running',
      payload: {
        items: [
          { id: 'a', text: 'Read code', status: 'done' },
          { id: 'b', text: 'Patch UI', status: 'running' },
        ],
      },
    }
    render(<ChatBlockInline block={block} />)
    expect(screen.getByText('Plan')).toBeTruthy()
    expect(screen.getByText('Read code')).toBeTruthy()
    expect(screen.getByText('Patch UI')).toBeTruthy()
  })
})

describe('task-list state marks', () => {
  it('names every item state for assistive tech, not by colour alone', () => {
    const block: ChatBlock = {
      id: 'plan-states',
      type: 'task-list',
      version: 1,
      title: 'Plan',
      status: 'running',
      payload: {
        items: [
          { id: 'a', text: 'Read code', status: 'done' },
          { id: 'b', text: 'Patch UI', status: 'running' },
          { id: 'c', text: 'Run tests', status: 'failed' },
          { id: 'd', text: 'Ship it', status: 'queued' },
        ],
      },
    }
    render(<ChatBlockInline block={block} />)
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Running' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Failed' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Queued' })).toBeTruthy()
  })
})
