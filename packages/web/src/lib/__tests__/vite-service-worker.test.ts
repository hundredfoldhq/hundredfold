// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import viteConfig from '../../../vite.config'

/** What the built service worker is told to do with a request, read from the options the PWA plugin is given. */

interface Rule {
  urlPattern: (context: { request: { mode: string; destination: string }; url: URL }) => boolean
  handler: string
}

const pwa = vi.hoisted(() => ({ rules: [] as unknown[] }))

vi.mock('vite-plugin-pwa', () => ({
  VitePWA: (options: { workbox: { runtimeCaching: unknown[] } }) => {
    pwa.rules = options.workbox.runtimeCaching
    return []
  },
}))

function handlersFor(path: string, destination = 'document'): string[] {
  if (typeof viteConfig === 'function') void viteConfig({ command: 'build', mode: 'production' })
  const request = { request: { mode: 'navigate', destination }, url: new URL(path, 'http://dashboard.test') }
  return (pwa.rules as Rule[]).filter((rule) => rule.urlPattern(request)).map((rule) => rule.handler)
}

describe('the service worker', () => {
  // A webhook's reply is whatever its app wrote: cached under the dashboard's key, it would be shown as the dashboard.
  it('leaves a webhook address alone when a browser opens one', () => {
    expect(handlersFor('/hooks/meal-prep/printed/a-secret')).toEqual([])
  })

  it('still keeps the dashboard for its own pages, the Hooks page among them', () => {
    for (const path of ['/', '/todos', '/hooks']) expect(handlersFor(path)).toEqual(['NetworkFirst'])
    expect(handlersFor('/api/apps')).toEqual(['NetworkOnly'])
  })

  // The page a custom app runs in comes with a policy of its own, and must not be kept as the dashboard, nor the dashboard shown for it.
  it('leaves what a frame shows alone, and the page of an app’s frame wherever it is opened', () => {
    expect(handlersFor('/app-frame.html', 'iframe')).toEqual([])
    expect(handlersFor('/app-frame.html')).toEqual([])
    expect(handlersFor('/todos', 'iframe')).toEqual([])
  })
})
