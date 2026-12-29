import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { forwardRef, lazy, memo, useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AppView } from '../app-view'
import { clearAppDirectory, setAppDirectory } from '../directory'
import { createShared } from '../sdk/shared'
import { useAppPath } from '../sdk/page'
import { useShared } from '../sdk/shared'
import * as sharedStoreModule from '../shared-store'
import { clearSharedStores, SharedStore } from '../shared-store'
import type { AppRow } from '../types'
import { appRow } from './fixtures'

/** The page's loader is the one thing faked: it hands back a module per build and records what was asked for. */
const loads = vi.hoisted(() => ({ calls: [] as string[], modules: new Map<string, Record<string, unknown>>(), fail: new Map<string, Error>() }))
vi.mock('../loader', () => ({
  loadAppModule: (id: string, build: string | undefined) => {
    loads.calls.push(`${id}@${build}`)
    const failure = loads.fail.get(`${id}@${build}`)
    if (failure) return Promise.reject(failure)
    return Promise.resolve(loads.modules.get(`${id}@${build}`) ?? {})
  },
}))
vi.mock('../api', () => ({ appsApi: { list: vi.fn() }, AppsApiError: class extends Error {} }))
import { appsApi } from '../api'

const shell = vi.hoisted(() => ({ native: false, opened: [] as string[] }))
vi.mock('@/lib/app-shell', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/app-shell')>()), isNativeShell: () => shell.native }))
vi.mock('@/platform', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/platform')>()), openExternal: async (url: string) => { shell.opened.push(url); return { ok: true } } }))
vi.mock('@/lib/gateway-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/gateway-transport')>()),
  gatewayTransport: () => ({ httpUrl: (path: string) => `https://gateway.example${path}` }),
}))


class FakeSocket {
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose = null
  onopen = null
  onerror = null
  close() {}
  send(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent)
  }
}

let socket: FakeSocket
let store: SharedStore
let rows: AppRow[]

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  shell.native = false
  loads.calls = []
  loads.modules.clear()
  loads.fail.clear()
  clearAppDirectory()
  clearSharedStores()
  socket = new FakeSocket()
  const deps = {
    openSocket: () => socket,
    post: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    schedule: () => () => undefined,
  }
  store = new SharedStore('meal-prep', deps)
  // The one store the app's handles and its view both reach, with a socket the test drives.
  vi.restoreAllMocks()
  vi.spyOn(sharedStoreModule, 'sharedStoreFor').mockImplementation((id) => (id === 'meal-prep' ? store : new SharedStore(id, deps)))
  rows = [appRow('meal-prep', { name: 'Meal prep', hasPanel: true, build: 'b1' })]
  vi.mocked(appsApi.list).mockImplementation(async () => rows)
})

async function mountAndRead(ui: React.ReactNode) {
  const view = render(<Shell>{ui}</Shell>)
  await act(async () => {
    setAppDirectory(rows)
  })
  return view
}

describe('AppView', () => {
  it('fetches nothing until it is drawn, and then the build the row names', async () => {
    expect(loads.calls).toEqual([])
    loads.modules.set('meal-prep@b1', { default: () => <p>full view</p>, Panel: () => <p>panel</p> })
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect(await screen.findByText('full view')).toBeTruthy()
    expect(loads.calls).toEqual(['meal-prep@b1'])
  })

  it('draws the panel for a panel, and the panel in the full view of an app that has no page', async () => {
    loads.modules.set('meal-prep@b1', { Panel: () => <p>panel</p> })
    const view = await mountAndRead(<AppView appId="meal-prep" part="panel" />)
    expect(await screen.findByText('panel')).toBeTruthy()
    view.unmount()
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect(await screen.findByText('panel')).toBeTruthy()
  })

  it('never mounts one app\'s view under another\'s id', async () => {
    let mounts = 0
    const Meal = () => {
      useEffect(() => void (mounts += 1), [])
      return <p>meal view</p>
    }
    loads.modules.set('meal-prep@b1', { default: Meal })
    loads.modules.set('pantry@p1', { default: () => <p>pantry view</p> })
    rows = [...rows, appRow('pantry', { build: 'p1' })]
    const view = await mountAndRead(<AppView appId="meal-prep" part="page" />)
    await screen.findByText('meal view')
    view.rerender(<Shell><AppView appId="pantry" part="page" /></Shell>)
    expect(await screen.findByText('pantry view')).toBeTruthy()
    expect(mounts).toBe(1)
  })

  it.each([
    ['memo', () => memo(() => <p>wrapped view</p>)],
    ['forwardRef', () => forwardRef<HTMLParagraphElement>((_props, ref) => <p ref={ref}>wrapped view</p>)],
    ['lazy', () => lazy(async () => ({ default: () => <p>wrapped view</p> }))],
  ])('draws a view wrapped in %s', async (_name, wrap) => {
    loads.modules.set('meal-prep@b1', { default: wrap() })
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect(await screen.findByText('wrapped view')).toBeTruthy()
  })

  it('tells the full view the path below the app', async () => {
    loads.modules.set('meal-prep@b1', { default: function Page() { return <p>at {useAppPath()}</p> } })
    await mountAndRead(<AppView appId="meal-prep" part="page" path="/session/today" />)
    expect(await screen.findByText('at /session/today')).toBeTruthy()
  })

  it('does not load an app that is off, that failed to build, or that is not installed, and says why', async () => {
    rows = [appRow('off', { enabled: false, status: 'disabled' }), appRow('broken', { status: 'error', error: 'app.tsx:3: unexpected token' })]
    const off = await mountAndRead(<AppView appId="off" part="page" />)
    expect(await screen.findByTestId('app-disabled')).toBeTruthy()
    off.unmount()
    const broken = await mountAndRead(<AppView appId="broken" part="page" />)
    expect((await screen.findByTestId('app-error')).textContent).toContain('app.tsx:3: unexpected token')
    broken.unmount()
    await mountAndRead(<AppView appId="ghost" part="page" />)
    expect(await screen.findByTestId('app-missing')).toBeTruthy()
    expect(loads.calls).toEqual([])
  })

  it('shows a load failure in the view, naming the app', async () => {
    loads.fail.set('meal-prep@b1', new Error('meal-prep failed to load: boom'))
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect((await screen.findByTestId('app-error')).textContent).toContain('boom')
  })

  it('keeps a throwing component inside its boundary, with a way to try again', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    loads.modules.set('meal-prep@b1', { default: () => { throw new Error('render blew up') } })
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect(await screen.findByText(/render blew up/)).toBeTruthy()
    spy.mockRestore()
  })

  it('imports a changed build, remounts on it, and the data it reads is where it was', async () => {
    // One store for the app, as the page has: the old build's handle and the new build's read the same key.
    const shared = createShared('meal-prep')
    const steps = shared.list<{ title: string }>('steps')
    const Old = () => <p>old label: {(useShared(steps) as { title: string }[]).map((s) => s.title).join(',')}</p>
    const New = () => <p>new label: {(useShared(steps) as { title: string }[]).map((s) => s.title).join(',')}</p>
    loads.modules.set('meal-prep@b1', { default: Old })
    loads.modules.set('meal-prep@b2', { default: New })

    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    await screen.findByText(/old label/)
    act(() => socket.send({ type: 'snapshot', version: 1, data: { steps: { kind: 'list', value: [{ id: 'a', updatedAt: 1, title: 'Chop onions' }] } } }))
    expect(screen.getByText('old label: Chop onions')).toBeTruthy()

    rows = [appRow('meal-prep', { name: 'Meal prep', hasPanel: true, build: 'b2' })]
    await act(async () => setAppDirectory(rows))

    expect(await screen.findByText('new label: Chop onions')).toBeTruthy()
    expect(screen.queryByText(/old label/)).toBeNull()
    expect(loads.calls).toEqual(['meal-prep@b1', 'meal-prep@b2'])
  })

  it('shows an app that went to error in the view, in place of its page', async () => {
    loads.modules.set('meal-prep@b1', { default: () => <p>full view</p> })
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    await screen.findByText('full view')
    rows = [appRow('meal-prep', { status: 'error', error: 'app.tsx:9: Unexpected "}"', build: undefined })]
    await act(async () => setAppDirectory(rows))
    await waitFor(() => expect(screen.getByTestId('app-error').textContent).toContain('Unexpected'))
    expect(screen.queryByText('full view')).toBeNull()
  })
})

describe('AppView in the installed app', () => {
  beforeEach(() => {
    shell.opened = []
    loads.modules.set('meal-prep@b1', { default: () => <p>full view</p>, Panel: () => <p>panel</p> })
  })

  it.each(['page', 'panel'] as const)('asks for no code for the %s, and says apps do not run there', async (part) => {
    shell.native = true
    await mountAndRead(<AppView appId="meal-prep" part={part} />)
    expect((await screen.findByTestId('app-native-shell')).textContent).toContain("Apps don't run in the installed app yet.")
    expect(screen.queryByText('full view')).toBeNull()
    expect(loads.calls).toEqual([])
  })

  it('opens the same app on the gateway in the system browser', async () => {
    shell.native = true
    await mountAndRead(<AppView appId="meal-prep" part="page" path="/session/today" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open in the browser' }))
    expect(shell.opened).toEqual(['https://gateway.example/apps/meal-prep/session/today'])
  })

  it('still says an app is off or failed, as it does anywhere', async () => {
    shell.native = true
    rows = [appRow('meal-prep', { status: 'error', error: 'broken' })]
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect((await screen.findByTestId('app-error')).textContent).toContain('broken')
  })

  it('changes nothing in a browser', async () => {
    shell.native = false
    await mountAndRead(<AppView appId="meal-prep" part="page" />)
    expect(await screen.findByText('full view')).toBeTruthy()
    expect(screen.queryByTestId('app-native-shell')).toBeNull()
    expect(loads.calls).toEqual(['meal-prep@b1'])
  })
})
