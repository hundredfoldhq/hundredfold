import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { gatewayFileRef } from '@/lib/gateway-file'
import { emptySplitLayout, openDocTab } from '../layout/split-layout'
import { viewTabId } from '../layout/view-tab'
import { usePhoneWorkspace, type PhoneWorkspaceArgs } from '../phone-workspace'

/* A phone names a board's own tab after what it shows wherever it names it: the header, and the back control of a
 * view pushed over it. */

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      listProjects: async () => ({ projects: [{ id: 'p', ref: 'platform:website', department: 'platform', slug: 'website', name: 'Website', description: null, archived: false }] }),
      getDepartments: async () => ({ departments: [{ slug: 'platform', prefix: 'PLT', createdAt: '', todoCount: 0 }] }),
      getOrg: async () => ({ departments: ['platform'], employees: [] }),
    },
  }
})

const board = 'board:platform:website'
const picture = viewTabId(gatewayFileRef('/api/files/abc', 'shot.png')!)

function workspace(...tabs: string[]) {
  const layout = tabs.reduce((current, tab) => openDocTab(current, null, tab), emptySplitLayout())
  // A view tab needs a pane to open in, which the board's tab before it makes.
  const args = {
    mobile: true, onList: false, sessions: [], subscribe: () => () => {},
    workingSet: { split: { layout, show: vi.fn() }, hydrated: false, adoptTabs: vi.fn(), vanish: vi.fn() },
  } as unknown as PhoneWorkspaceArgs
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderHook(() => usePhoneWorkspace(args), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}

describe('a board tab on a phone', () => {
  it('is named after what it shows in the header', async () => {
    const { result } = workspace(board)
    await waitFor(() => expect(result.current.title).toBe('Website'))
  })

  it('is named the same on the back control of a view over it', async () => {
    const { result } = workspace(board, picture)
    await waitFor(() => expect(result.current.back?.label).toBe('Website'))
  })
})
