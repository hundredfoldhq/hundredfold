import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand } from '@/lib/commands'
import { listAvailableCommands, resetCommandRegistry } from '@/lib/commands/registry'
import { clearAppDirectory } from '../directory'
import { AppPaletteCommands } from '../palette-commands'
import { appRow } from './fixtures'

const reportLoadFailure = vi.fn()

vi.mock('@/lib/report-load-failure', () => ({ reportLoadFailure: (what: string) => reportLoadFailure(what) }))
// What a stale tab after a deploy, or a dropped connection, makes of the runner's chunk.
vi.mock('../command-runner', () => {
  throw new Error('Failed to fetch dynamically imported module')
})
vi.mock('../api', () => ({ appsApi: { list: vi.fn() }, AppsApiError: class extends Error {} }))
import { appsApi } from '../api'

beforeEach(() => {
  reportLoadFailure.mockClear()
  clearAppDirectory()
  resetCommandRegistry()
  vi.mocked(appsApi.list).mockResolvedValue([
    appRow('meal-prep', { name: 'Meal prep', commands: [{ id: 'start-next', title: 'Start next step' }] }),
  ])
})

describe('an app palette command whose runner chunk cannot load', () => {
  it('says so, naming the command, and keeps the page standing', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AppPaletteCommands />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(listAvailableCommands().some((command) => command.meta.id === 'app:meal-prep:start-next')).toBe(true))

    await act(async () => {
      runCommand('app:meal-prep:start-next')
    })

    await waitFor(() => expect(reportLoadFailure).toHaveBeenCalledWith('The app command "Start next step"'))
  })
})
