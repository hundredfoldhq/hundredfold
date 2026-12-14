import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TreeCollapsedCount, type HiddenTreeSignal, type TreeRowMeta } from '@/components/chat/session-tree-row'

/* A folded parent's count says, in words, what it hides: the tint alone is colour. */

function meta(hiddenSignal: HiddenTreeSignal, descendantCount = 3): TreeRowMeta {
  return { depth: 0, hasChildren: true, collapsed: true, descendantCount, hiddenSignal, onToggle: () => {} }
}

describe('TreeCollapsedCount', () => {
  it.each([
    ['error', /3 nested sessions hidden, one recently failed/],
    ['running', /3 nested sessions hidden, one still working/],
    ['unread', /3 nested sessions hidden, some unread/],
  ] as const)('states a hidden %s child in text', (signal, name) => {
    render(<TreeCollapsedCount meta={meta(signal)} />)
    expect(screen.getByText(name)).toBeTruthy()
  })

  it('states a quiet hidden count in text too', () => {
    render(<TreeCollapsedCount meta={meta(null, 1)} />)
    expect(screen.getByText('1 nested session hidden')).toBeTruthy()
  })
})
