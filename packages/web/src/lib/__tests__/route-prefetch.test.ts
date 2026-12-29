import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { prefetchRoute, registerRoutePrefetch } from '../route-prefetch'

const unhandled = vi.fn()
beforeEach(() => { process.on('unhandledRejection', unhandled) })
afterEach(() => { process.off('unhandledRejection', unhandled) })

it('a prefetch that fails is nobody\'s error', async () => {
  registerRoutePrefetch('/broken', () => Promise.reject(new Error('Failed to fetch dynamically imported module')))
  prefetchRoute('/broken')
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(unhandled).not.toHaveBeenCalled()
})
