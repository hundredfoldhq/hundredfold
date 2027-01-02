import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { emojiForName } from '@/lib/emoji-pool'
import { MultiChatGrid } from '../multi-chat-grid'

vi.mock('@/components/chat/chat-pane', () => ({
  ChatPane: ({ sessionId, multiPane, paneTitle, paneEmployee, onClose }: {
    sessionId: string | null
    multiPane?: boolean
    paneTitle?: string
    paneEmployee?: string
    onClose?: () => void
  }) => (
    <output data-multi-pane={String(multiPane)} data-pane-title={paneTitle} data-pane-employee={paneEmployee}>
      {sessionId ?? 'new'}
      {paneEmployee ? <span>{emojiForName(paneEmployee)}</span> : null}
      {multiPane && onClose ? <button type="button" onClick={onClose}>Close {paneTitle}</button> : null}
    </output>
  ),
}))

type GridProps = ComponentProps<typeof MultiChatGrid>

const noop = vi.fn()

function gridProps(overrides: Partial<GridProps> = {}): GridProps {
  return {
    sessionIds: ['a'],
    focusedId: 'a',
    primary: {
      paneKey: 'a',
      sessionId: 'a',
      pendingUserMessage: undefined,
      initialEmployee: undefined,
      onSessionCreated: noop,
      viewMode: 'chat',
      focusTrigger: 0,
      delegatedActivity: undefined,
    },
    viewport: { width: 1440, height: 900, mobile: false },
    metaById: {},
    sessionTitleFor: () => undefined,
    runtime: { portalName: 'Gateway', subscribe: () => noop },
    scrollTopFor: () => undefined,
    viewModeFor: () => 'chat',
    focusTriggerFor: () => 0,
    delegatedActivityFor: () => undefined,
    onFocus: noop,
    onRemove: noop,
    onMeta: noop,
    onNewMeta: noop,
    onPeek: noop,
    onNewChat: noop,
    onRefresh: noop,
    onContentReady: noop,
    ...overrides,
  }
}

const PHONE = { width: 390, height: 844, mobile: true }

function crossfade(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-mobile-thread-pane]')
}

describe('MultiChatGrid close labels', () => {
  it('wires three distinct pane identities and pane-scoped close actions', () => {
    const onRemove = vi.fn()
    const noop = vi.fn()
    render(
      <MultiChatGrid
        sessionIds={['a', 'b', 'c']}
        focusedId="a"
        primary={{ paneKey: 'a', sessionId: 'a', pendingUserMessage: undefined, initialEmployee: undefined, onSessionCreated: noop, viewMode: 'chat', focusTrigger: 0, delegatedActivity: undefined }}
        viewport={{ width: 1440, height: 900 }}
        metaById={{
          a: { sessionId: 'a', title: '#1 - Alpha', employee: 'alpha-lead' },
          b: { sessionId: 'b', title: '#2 - Bravo', employee: 'bravo-lead' },
          c: { sessionId: 'c', title: '#3 - Charlie', employee: 'charlie-lead' },
        }}
        sessionTitleFor={() => undefined}
        runtime={{ portalName: 'Gateway', subscribe: () => noop }}
        scrollTopFor={() => undefined}
        viewModeFor={() => 'chat'}
        focusTriggerFor={() => 0}
        delegatedActivityFor={() => undefined}
        onFocus={noop}
        onRemove={onRemove}
        onMeta={noop}
        onNewMeta={noop}
        onPeek={noop}
        onNewChat={noop}
        onRefresh={noop}
        onContentReady={noop}
      />,
    )

    for (const [id, title, employee] of [
      ['a', '#1 - Alpha', 'alpha-lead'],
      ['b', '#2 - Bravo', 'bravo-lead'],
      ['c', '#3 - Charlie', 'charlie-lead'],
    ]) {
      const pane = screen.getByTestId(`pane-${id}`)
      expect(pane.querySelector('[data-multi-pane="true"]')?.getAttribute('data-pane-title')).toBe(title)
      expect(pane.textContent).toContain(emojiForName(employee))
    }

    fireEvent.click(screen.getByRole('button', { name: 'Close #2 - Bravo' }))
    expect(onRemove).toHaveBeenCalledOnce()
    expect(onRemove).toHaveBeenCalledWith('b')
  })

  it('prefers live metadata and replaces UUID-only titles with the generic label', () => {
    const uuidTitle = '00000000-0000-0000-0000-000000000000'
    render(<MultiChatGrid {...gridProps({
      sessionIds: ['a', 'b'],
      metaById: {
        a: { sessionId: 'a', title: 'Live release plan' },
        b: { sessionId: 'b', title: uuidTitle },
      },
      sessionTitleFor: (id) => id === 'a' ? 'Stale release plan' : uuidTitle,
    })} />)

    expect(screen.getByRole('button', { name: 'Close Live release plan' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close Chat' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `Close ${uuidTitle}` })).toBeNull()
  })

  it('appends a session-less primary pane after every live session pane', () => {
    const noop = vi.fn()
    render(
      <MultiChatGrid
        sessionIds={['a', 'b']}
        focusedId="a"
        primary={{
          paneKey: 'composer',
          sessionId: null,
          pendingUserMessage: undefined,
          initialEmployee: undefined,
          onSessionCreated: noop,
          viewMode: 'chat',
          focusTrigger: 0,
          delegatedActivity: undefined,
        }}
        viewport={{ width: 1440, height: 900 }}
        metaById={{}}
        sessionTitleFor={() => undefined}
        runtime={{ portalName: 'Gateway', subscribe: () => noop }}
        scrollTopFor={() => undefined}
        viewModeFor={() => 'chat'}
        focusTriggerFor={() => 0}
        delegatedActivityFor={() => undefined}
        onFocus={noop}
        onRemove={noop}
        onMeta={noop}
        onNewMeta={noop}
        onPeek={noop}
        onNewChat={noop}
        onRefresh={noop}
        onContentReady={noop}
      />,
    )

    expect(Array.from(document.querySelectorAll('[data-chat-grid-pane]')).map((pane) => (
      pane.getAttribute('data-chat-grid-pane')
    ))).toEqual(['a', 'b', 'composer'])
  })

})
