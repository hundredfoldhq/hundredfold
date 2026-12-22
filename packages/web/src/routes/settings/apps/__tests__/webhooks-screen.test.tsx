import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createBrowserRouter, createMemoryRouter, RouterProvider } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appRow } from '@/apps/__tests__/fixtures'

const api = vi.hoisted(() => ({ list: vi.fn(), webhooks: vi.fn(), rotateWebhook: vi.fn(), webhookCalls: vi.fn(), webhookCall: vi.fn() }))
vi.mock('@/apps/api', () => ({ appsApi: api, AppsApiError: class extends Error {} }))
vi.mock('@/components/page-layout', () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
const copied = vi.hoisted(() => ({ texts: [] as string[], ok: true }))
vi.mock('@/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  copyText: async (text: string) => {
    copied.texts.push(text)
    return { status: copied.ok ? 'performed' : 'unsupported' }
  },
}))

import AppsSettingsPage from '../page'

const URL_1 = 'https://gateway.example/hooks/meal-prep/printed/first-secret-value'
const URL_2 = 'https://gateway.example/hooks/meal-prep/printed/second-secret-value'

beforeEach(() => {
  copied.texts = []
  copied.ok = true
  for (const fn of Object.values(api)) fn.mockReset()
  api.list.mockResolvedValue([appRow('meal-prep', { name: 'Meal prep', webhooks: [{ name: 'printed' }] }), appRow('plain', { name: 'Plain' })])
  api.webhooks.mockResolvedValue([{ name: 'printed', help: 'The printer calls this.', url: URL_1, createdAt: 1 }])
  api.webhookCalls.mockResolvedValue([{ id: 'c1', at: Date.UTC(2026, 0, 2), method: 'POST', status: 204, durationMs: 12 }])
  api.webhookCall.mockResolvedValue({
    id: 'c1', at: 0, method: 'POST', status: 204, durationMs: 12,
    headers: { 'content-type': 'application/json' }, query: { from: 'printer' }, body: '<img src=x onerror=alert(1)>', bodyTruncated: true,
  })
})

function show(at = '/settings/apps') {
  const router = createMemoryRouter([{ path: '/settings/apps', element: <AppsSettingsPage /> }], { initialEntries: [at] })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

async function open() {
  const router = show()
  fireEvent.click(await screen.findByRole('button', { name: 'Show the webhooks of Meal prep' }))
  await screen.findByTestId('webhook-printed')
  return router
}

const address = () => screen.getByTestId('webhook-address-printed').textContent

describe('Settings › Apps › webhooks', () => {
  it('is offered only for an app with webhooks, and goes back to the list', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'All apps' }))
    expect(screen.queryByRole('button', { name: 'Show the webhooks of Plain' })).toBeNull()
    expect(screen.getByTestId('app-row-plain')).toBeTruthy()
  })

  it('has an address of its own, naming the app and no secret, which Back leaves for the list', async () => {
    const router = await open()
    expect(router.state.location.search).toBe('?webhooks=meal-prep')
    expect(JSON.stringify(router.state.location)).not.toContain('first-secret-value')
    await act(() => router.navigate(-1))
    expect(await screen.findByTestId('app-row-plain')).toBeTruthy()
    expect(router.state.location.search).toBe('')
  })

  it('stays put on a reload, and then "All apps" goes to the list without adding to the history', async () => {
    const router = show('/settings/apps?webhooks=meal-prep')
    await screen.findByTestId('webhook-printed')
    fireEvent.click(screen.getByRole('button', { name: 'All apps' }))
    expect(await screen.findByTestId('app-row-plain')).toBeTruthy()
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('"All apps" goes back the way it came, once however often it is pressed', async () => {
    window.history.replaceState(null, '', '/elsewhere')
    window.history.pushState(null, '', '/settings/apps')
    const router = createBrowserRouter([{ path: '*', element: <AppsSettingsPage /> }])
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Show the webhooks of Meal prep' }))
    await screen.findByTestId('webhook-printed')
    const all = screen.getByRole('button', { name: 'All apps' })
    const back = vi.spyOn(window.history, 'go')
    fireEvent.click(all)
    fireEvent.click(all)
    expect(await screen.findByTestId('app-row-plain')).toBeTruthy()
    expect(back.mock.calls).toEqual([[-1]])
    back.mockRestore()
    expect(router.state.historyAction).toBe('POP')
    expect(window.location.pathname).toBe('/settings/apps')
    router.dispose()
  })

  it('draws the address masked until revealed, and copies the real one', async () => {
    await open()
    expect(address()).toBe('https://gateway.example/hooks/meal-prep/printed/••••••••••••')
    expect(document.body.textContent).not.toContain('first-secret-value')
    fireEvent.click(screen.getByRole('button', { name: 'Copy the printed address' }))
    await screen.findByText('Copied')
    expect(copied.texts).toEqual([URL_1])
    expect(address()).not.toContain('first-secret-value')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal the printed address' }))
    expect(address()).toBe(URL_1)
    fireEvent.click(screen.getByRole('button', { name: 'Hide the printed address' }))
    expect(address()).not.toContain('first-secret-value')
  })

  it('shows the address to be selected when it cannot be copied', async () => {
    copied.ok = false
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Copy the printed address' }))
    await screen.findByText('Could not copy. Select the address instead.')
    expect(address()).toBe(URL_1)
  })

  it('asks before replacing an address, saying the old one stops working', async () => {
    api.rotateWebhook.mockResolvedValue({ name: 'printed', url: URL_2 })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Replace the printed address' }))
    expect(screen.getByTestId('webhook-rotate-printed').textContent).toContain('The old address stops working at once.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(api.rotateWebhook).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Reveal the printed address' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy the printed address' }))
    await screen.findByText('Copied')
    api.webhooks.mockResolvedValue([{ name: 'printed', url: URL_2, createdAt: 2 }])
    fireEvent.click(screen.getByRole('button', { name: 'Replace the printed address' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make new address' }))
    await screen.findByText('New address made. The old one no longer works.')
    expect(api.rotateWebhook).toHaveBeenCalledWith('meal-prep', 'printed')
    // The new address starts covered, and nothing has been copied of it.
    await waitFor(() => expect(screen.queryByText('Copied')).toBeNull())
    expect(address()).not.toContain('second-secret-value')
    fireEvent.click(screen.getByRole('button', { name: 'Reveal the printed address' }))
    expect(address()).toBe(URL_2)
  })

  it('says why a replacement was refused', async () => {
    api.rotateWebhook.mockRejectedValue(new Error('only the operator may do this'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Replace the printed address' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make new address' }))
    expect((await screen.findByRole('alert')).textContent).toBe('only the operator may do this')
  })

  it('lists calls and shows one payload as text, never as markup', async () => {
    await open()
    expect(api.webhookCalls).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show the calls of printed' }))
    fireEvent.click(await screen.findByRole('button', { name: /POST/ }))
    const call = await screen.findByTestId('webhook-call')
    expect(within(call).getByLabelText('Body (cut: only the start is kept)').textContent).toBe('<img src=x onerror=alert(1)>')
    expect(within(call).getByLabelText('Query').textContent).toBe('from: printer')
    expect(within(call).getByLabelText('Headers').textContent).toBe('content-type: application/json')
    expect(call.querySelector('img')).toBeNull()
  })
})
