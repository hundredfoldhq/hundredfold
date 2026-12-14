import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { BackgroundActivityStatus } from '../background-activity-status'
import { SubagentOpenContext, type OpenSubagent } from '../file-open-context'
import { useSubagentView } from '../use-subagent-view'
import SubagentChatView from '../subagent-chat-view'
import type { BackgroundTaskWait } from '@/lib/session-waits'
import { getSubagentTranscript, type SubagentEntry, type SubagentTranscriptResponse } from '@/lib/subagent-transcript'
import { PARENT, getSessionWaits, iso, monitor, respond } from './session-waits-fixtures'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api, getSessionWaits: vi.fn() } }
})
vi.mock('@/lib/subagent-transcript', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/subagent-transcript')>()
  return { ...actual, getSubagentTranscript: vi.fn() }
})

const getTranscript = () => vi.mocked(getSubagentTranscript)

const subagent: BackgroundTaskWait = {
  kind: 'subagent',
  id: 'a0123456789abcdef',
  description: 'Count the lines',
  command: null,
  agentType: 'general-purpose',
  startedAt: iso(90_000),
  lastOutput: null,
  timeoutMs: null,
}

const prompt: SubagentEntry = { kind: 'prompt', text: 'Read notes.txt and count its lines.', at: null }
const tool: SubagentEntry = { kind: 'tool', id: 't1', name: 'Bash', input: 'wc -l notes.txt', result: '1 notes.txt', isError: false, at: null }
const said: SubagentEntry = { kind: 'text', text: 'The file has **one** line.', at: null }

const transcript = (entries: SubagentEntry[], updatedAt = new Date().toISOString()): SubagentTranscriptResponse =>
  ({ sessionId: PARENT, agentId: subagent.id, available: true, entries, truncated: false, updatedAt })
const unavailable = (reason: 'not-found' | 'unreadable' | 'no-conversation'): SubagentTranscriptResponse =>
  ({ sessionId: PARENT, agentId: subagent.id, available: false, reason })

/** What the chat pane does: the status line, whose popup's sub-agent row opens the sub-agent's view. */
function Pane({ active, session = PARENT }: { active: boolean; session?: string }) {
  const view = useSubagentView(session)
  return (
    <BackgroundActivityStatus
      activity={active ? { activeAgents: 1, subAgents: 1 } as never : null}
      delegatedActivity={active ? { activeSessions: 1, employees: ['alpha-builder'] } : null}
      sessionId={session}
      onOpenSubagent={view.open}
    />
  )
}

function mount(openTab: OpenSubagent | null = vi.fn<OpenSubagent>(() => true)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SubagentOpenContext.Provider value={openTab}><Pane active /></SubagentOpenContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openSubagentRow() {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /working/i }))
  const popup = await screen.findByRole('dialog')
  const row = await within(popup).findByRole('button', { name: /Count the lines/ })
  await user.click(row)
  return user
}

/** The `subagent:` tab's body (DocView draws it): the sub-agent's conversation, read-only. */
function mountTabView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SubagentChatView sessionId={PARENT} agent={{ id: subagent.id, description: subagent.description ?? '', agentType: subagent.agentType ?? null }} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeAll(async () => {
  await import('@/components/chat/subagent-chat-view')
})

beforeEach(() => {
  getSessionWaits().mockReset()
  getTranscript().mockReset()
  getSessionWaits().mockResolvedValue(respond([monitor, subagent]))
})

describe('a background sub-agent row in the waiting-on popup', () => {
  it('is a button only where there is a view to open, and a monitor never is', async () => {
    mount()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /working/i }))
    const popup = await screen.findByRole('dialog')
    const rows = await within(popup).findAllByTestId('background-wait-row')

    expect(rows.map((row) => [row.getAttribute('data-kind'), row.tagName])).toEqual([['monitor', 'DIV'], ['subagent', 'BUTTON']])
  })

  it('opens the sub-agent as its subagent: tab beside the chat, closes the popup, and draws no dialog of its own', async () => {
    const openTab = vi.fn<OpenSubagent>(() => true)
    mount(openTab)
    await openSubagentRow()

    expect(openTab).toHaveBeenCalledTimes(1)
    expect(openTab).toHaveBeenCalledWith({ sessionId: PARENT, agentId: subagent.id, description: 'Count the lines', agentType: 'general-purpose' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The tab reads the transcript; the row does not.
    expect(getTranscript()).not.toHaveBeenCalled()
  })

  it('draws no dialog even if the opener says no', async () => {
    const openTab = vi.fn<OpenSubagent>(() => false)
    mount(openTab)
    await openSubagentRow()
    expect(openTab).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(getTranscript()).not.toHaveBeenCalled()
  })

  it('does nothing with no tab host, rather than open a sheet', async () => {
    mount(null)
    await openSubagentRow()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(getTranscript()).not.toHaveBeenCalled()
  })
})

describe('the sub-agent tab\'s view', () => {
  it('shows the sub-agent\'s prompt, tool calls and answer, read-only', async () => {
    getTranscript().mockResolvedValue(transcript([prompt, tool, said]))
    mountTabView()
    await waitFor(() => expect(screen.getByText(/Read notes.txt and count its lines/)).toBeTruthy())
    expect(getTranscript().mock.calls[0].slice(0, 2)).toEqual([PARENT, subagent.id])
    expect(screen.getByTestId('subagent-title').textContent).toBe('Count the lines')
    // The chat's own transcript view draws it; the finished turn folds its calls into a summary, as a chat's does.
    expect(screen.getByText('1 tool')).toBeTruthy()
    expect(screen.getByText('one')).toBeTruthy()
    expect(screen.getByTestId('subagent-readonly')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reads again while it is open, and shows what the sub-agent has written since', async () => {
    getTranscript().mockResolvedValueOnce(transcript([prompt, { ...tool, result: null }]))
    getTranscript().mockResolvedValue(transcript([prompt, tool, said]))
    mountTabView()
    await waitFor(() => expect(screen.getByText(/Read notes.txt and count its lines/)).toBeTruthy())
    expect(screen.getByText(/running…/)).toBeTruthy()
    expect(screen.queryByText('one')).toBeNull()
    await waitFor(() => expect(screen.getByText('one')).toBeTruthy(), { timeout: 5000 })
    expect(screen.getByTestId('subagent-activity').getAttribute('data-live')).toBe('true')
  })

  it.each([
    ['not-found', /has not written a transcript/],
    ['unreadable', /could not read it/],
    ['no-conversation', /no Claude conversation/],
  ] as const)('says the transcript is not available when it is %s', async (reason, why) => {
    getTranscript().mockResolvedValue(unavailable(reason))
    mountTabView()
    const note = await screen.findByTestId('subagent-unavailable')
    expect(note.textContent).toContain('Transcript not available')
    expect(note.textContent).toMatch(why)
    expect(screen.queryByTestId('subagent-transcript')).toBeNull()
  })

  it('says so when the read itself fails', async () => {
    getTranscript().mockRejectedValue(new Error('boom'))
    mountTabView()
    expect(await screen.findByText(/Could not load this sub-agent/)).toBeTruthy()
  })

  it('marks a sub-agent that has given its answer as finished, however long ago', async () => {
    getTranscript().mockResolvedValue(transcript([prompt, said], iso(5 * 60_000)))
    mountTabView()
    const activity = await screen.findByTestId('subagent-activity')
    expect(activity.getAttribute('data-live')).toBe('false')
    expect(activity.textContent).toBe('Finished')
  })

  it('marks a sub-agent that stopped mid-task as quiet', async () => {
    getTranscript().mockResolvedValue(transcript([prompt, { ...tool, result: null }], iso(5 * 60_000)))
    mountTabView()
    const activity = await screen.findByTestId('subagent-activity')
    expect(activity.getAttribute('data-live')).toBe('false')
    expect(activity.textContent).toMatch(/Quiet for/)
  })
})
