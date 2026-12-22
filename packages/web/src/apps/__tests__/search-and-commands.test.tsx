import '@/test/preload-dialogs'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GlobalSearch } from '@/components/global-search'
import { listAvailableCommands } from '@/lib/commands/registry'
import { runCommand } from '@/lib/commands'
import { resetCommandRegistry } from '@/lib/commands/registry'
import type { GlobalSearchWire } from '@/lib/search-api'
import { clearAppDirectory, setAppDirectory } from '../directory'
import { AppPaletteCommands } from '../palette-commands'
import { appResultHref } from '../result-path'
import { clearHostBridge, registerHostNavigator, registerHostNotificationSink } from '../sdk/host-bridge'
import { createPageApi } from '../sdk/page'
import * as sharedStoreModule from '../shared-store'
import { SharedStore } from '../shared-store'
import type { AppRow } from '../types'
import { appRow } from './fixtures'

const loads = vi.hoisted(() => ({ calls: [] as string[], module: {} as Record<string, unknown> }))
vi.mock('../loader', () => ({
  loadAppModule: (id: string, build: string | undefined) => {
    loads.calls.push(`${id}@${build}`)
    return Promise.resolve(loads.module)
  },
}))
vi.mock('../api', () => ({ appsApi: { list: vi.fn() }, AppsApiError: class extends Error {} }))
import { appsApi } from '../api'

const shell = vi.hoisted(() => ({ native: false }))
vi.mock('@/lib/app-shell', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/app-shell')>()), isNativeShell: () => shell.native }))

const search = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('@/routes/settings-provider', () => ({ useSettings: () => ({ settings: { portalName: 'Sandbox' } }) }))
vi.mock('@/components/chat/file-open-context', () => ({ useOpenTodosTab: () => undefined }))
vi.mock('@/components/global-search/use-global-search', () => ({ useGlobalSearch: () => ({ data: search.data, error: null, isFetching: false, isPending: false }) }))
vi.mock('@/components/global-search/use-todo-workbench', () => ({ useTodoWorkbench: () => undefined }))

let rows: AppRow[]
const notices: Array<{ title: string; level: string }> = []
const navigated: string[] = []

const STEP_ROW = appRow('meal-prep', { name: 'Meal prep', build: 'b1', commands: [{ id: 'start-next', title: 'Start next step', keywords: ['cook'] }] })

beforeEach(() => {
  shell.native = false
  loads.calls = []
  loads.module = {}
  notices.length = 0
  navigated.length = 0
  search.data = undefined
  localStorage.clear()
  clearAppDirectory()
  clearHostBridge()
  resetCommandRegistry()
  vi.restoreAllMocks()
  // A store that is already up to date, so a command does not wait for a socket.
  vi.spyOn(sharedStoreModule, 'sharedStoreFor').mockImplementation((id) => {
    const store = new SharedStore(id, { openSocket: () => ({ close() {}, onmessage: null, onclose: null, onopen: null, onerror: null }), post: vi.fn(), schedule: () => () => undefined })
    vi.spyOn(store, 'current').mockReturnValue(true)
    return store
  })
  rows = [STEP_ROW]
  vi.mocked(appsApi.list).mockImplementation(async () => rows)
  registerHostNotificationSink((notice) => void notices.push(notice))
  registerHostNavigator((path) => void navigated.push(path))
})

afterEach(() => resetCommandRegistry())

const commandTitles = () => listAvailableCommands().filter((c) => c.meta.id.startsWith('app:')).map((c) => `${c.meta.category}: ${c.meta.title}`)

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

function mount(children: React.ReactNode) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        {children}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const run = async (id: `app:${string}`) => {
  await act(async () => {
    runCommand(id)
  })
}

describe('app commands in the palette', () => {
  it('lists each command as "<App>: <title>" from the row, loading no app code', async () => {
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(commandTitles()).toEqual(['Meal prep: Start next step']))
    expect(listAvailableCommands().find((c) => c.meta.id === 'app:meal-prep:start-next')!.meta.aliases).toEqual(['cook'])
    expect(loads.calls).toEqual([])
  })

  it('lists none for an app that is off or does not load', async () => {
    rows = [appRow('off', { enabled: false, commands: STEP_ROW.commands }), appRow('broken', { status: 'error', commands: STEP_ROW.commands }), STEP_ROW]
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(commandTitles()).toEqual(['Meal prep: Start next step']))
  })

  it('loads the app\'s code when a command is run, and runs that command', async () => {
    const ran = vi.fn()
    loads.module = { commands: [{ id: 'other', run: vi.fn() }, { id: 'start-next', run: ran }] }
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(commandTitles()).toHaveLength(1))
    await run('app:meal-prep:start-next')
    await waitFor(() => expect(ran).toHaveBeenCalledTimes(1))
    expect(loads.calls).toEqual(['meal-prep@b1'])
    expect(notices).toEqual([])
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['its run throws', { commands: [{ id: 'start-next', run: () => Promise.reject(new Error('the oven is busy')) }] }, 'the oven is busy'],
    ['the build no longer has it', { commands: [] }, 'it has no command "start-next"'],
  ])('shows a notice naming the app when %s', async (_case, module, reason) => {
    loads.module = module
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(commandTitles()).toHaveLength(1))
    await run('app:meal-prep:start-next')
    await waitFor(() => expect(notices).toEqual([{ level: 'error', title: `Meal prep: "Start next step" failed. ${reason}` }]))
  })

  it('waits for the data as it is now when the app\'s views have been closed since it last arrived', async () => {
    const sockets: Array<{ onmessage: ((event: { data: string }) => void) | null }> = []
    const store = new SharedStore('meal-prep', {
      openSocket: () => {
        const socket = { close() {}, onmessage: null, onclose: null, onopen: null, onerror: null }
        sockets.push(socket)
        return socket
      },
      post: vi.fn(),
      schedule: () => () => undefined,
    })
    const snapshot = (version: number, value: string) => act(() => sockets.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'snapshot', version, data: { dish: { kind: 'value', value } } }) }))
    // A view had the data, and was closed.
    const closeView = store.acquire()
    snapshot(1, 'old')
    closeView()
    vi.mocked(sharedStoreModule.sharedStoreFor).mockReturnValue(store)
    const seen: unknown[] = []
    loads.module = { commands: [{ id: 'start-next', run: () => void seen.push(store.snapshot().dish?.value) }] }
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(commandTitles()).toHaveLength(1))
    await run('app:meal-prep:start-next')
    expect(sockets).toHaveLength(2)
    expect(seen).toEqual([])
    snapshot(3, 'new')
    await waitFor(() => expect(seen).toEqual(['new']))
  })

  it('opens the app\'s view in the installed app, which says to use the browser, and loads nothing', async () => {
    shell.native = true
    mount(<AppPaletteCommands />)
    await waitFor(() => expect(listAvailableCommands().some((c) => c.meta.id === 'app:meal-prep:start-next')).toBe(true))
    await run('app:meal-prep:start-next')
    expect(navigated).toEqual(['/apps/meal-prep'])
    expect(loads.calls).toEqual([])
  })
})

function found(apps: GlobalSearchWire['apps']): GlobalSearchWire {
  return { query: 'rice', parsed: { facets: [], freeText: 'rice', literal: false }, results: [], counts: {} as GlobalSearchWire['counts'], truncated: [], apps }
}

describe('app results in global search', () => {
  it('lists them under the app\'s name and opens the app\'s page at the result\'s path', async () => {
    setAppDirectory(rows)
    search.data = found([{ appId: 'meal-prep', name: 'Meal prep', results: [{ id: 'a', title: 'Cook rice', subtitle: 'waiting', path: '/steps/a' }] }])
    mount(<GlobalSearch initialOpen initialQuery="rice" />)
    const row = await screen.findByTestId('search-row-app:meal-prep:a')
    expect(within(row).getByText('Cook rice')).toBeTruthy()
    expect(within(row).getByText('waiting')).toBeTruthy()
    fireEvent.click(row)
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/apps/meal-prep/steps/a'))
  })

  it('draws what an app wrote as text, never as markup', async () => {
    search.data = found([{ appId: 'meal-prep', name: 'Meal prep', results: [{ id: 'a', title: '<img src=x onerror=alert(1)>', subtitle: '<b>bold</b>' }] }])
    mount(<GlobalSearch initialOpen initialQuery="rice" />)
    const row = await screen.findByTestId('search-row-app:meal-prep:a')
    expect(row.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(document.querySelector('img[src="x"]')).toBeNull()
    expect(document.querySelector('[role="option"] b')).toBeNull()
  })
})

describe('where an app\'s result opens', () => {
  it.each([
    ['/steps/a', '/apps/meal-prep/steps/a'],
    ['steps/a', '/apps/meal-prep/steps/a'],
    ['/day?on=monday', '/apps/meal-prep/day?on=monday'],
    [undefined, '/apps/meal-prep'],
  ])('opens %s below the app', (path, href) => {
    expect(appResultHref('meal-prep', path)).toBe(href)
  })

  it.each(['//host.example', '/\\host.example', '..', '/../settings', '/a/%2e%2e/b', '/a%2f..%2fb', 'javascript:alert(1)', 'https://host.example', ' /x', '/\t/host', '/%'])(
    'opens the app\'s page for %j',
    (path) => {
      expect(appResultHref('meal-prep', path)).toBe('/apps/meal-prep')
    },
  )
})

describe('AppLink', () => {
  it('looks like a link by default, and keeps the classes it is given', () => {
    const { AppLink } = createPageApi('meal-prep')
    render(
      <>
        <AppLink to="/">plain</AppLink>
        <AppLink to="/" className="button">styled</AppLink>
      </>,
    )
    expect(screen.getByText('plain').className).toBe('app-link')
    expect(screen.getByText('styled').className).toBe('app-link button')
  })
})
