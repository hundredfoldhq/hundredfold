import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PluginsRemovedNotice } from '../plugins-removed-notice'

const gateway = vi.hoisted(() => ({ pending: true, status: 200, calls: [] as string[] }))

vi.mock('@/lib/auth', () => ({
  authFetch: async (url: string, init?: RequestInit) => {
    gateway.calls.push(`${init?.method} ${url}`)
    if (init?.method === 'DELETE' && gateway.status === 200) gateway.pending = false
    return { ok: gateway.status === 200, status: gateway.status, json: async () => ({ pending: gateway.pending, docsUrl: 'https://docs.example.test/apps.md' }) }
  },
}))

const mount = () => render(<PluginsRemovedNotice />)
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeEach(() => {
  gateway.pending = true
  gateway.status = 200
  gateway.calls = []
})

describe('the notice that plugins no longer load', () => {
  it('says so, links the apps docs, and goes once dismissed', async () => {
    mount()

    expect((await screen.findByRole('status')).textContent).toContain('Plugins no longer load')
    expect(screen.getByRole('link', { name: 'Read the apps docs' }).getAttribute('href')).toBe('https://docs.example.test/apps.md')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))

    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(gateway.calls).toContain('DELETE /api/notices/plugins-removed')
  })

  it('draws nothing where there were never plugins', async () => {
    gateway.pending = false

    const { container } = mount()
    await settle()

    expect(gateway.calls).toHaveLength(1)
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when the gateway cannot say', async () => {
    gateway.status = 404

    const { container } = mount()
    await settle()

    expect(gateway.calls).toHaveLength(1)
    expect(container.innerHTML).toBe('')
  })

  it('stays, saying so, when a dismissal fails', async () => {
    mount()
    const dismiss = await screen.findByRole('button', { name: 'Dismiss' })

    gateway.status = 500
    fireEvent.click(dismiss)

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Could not dismiss'))
  })
})
