import type { ReactElement } from 'react'
import { render as rtlRender, type RenderOptions, type RenderResult } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { SessionOpenContext } from '../file-open-context'

/** A transcript's session links need the query cache and the router, as they have in the app. */
export function render(ui: ReactElement, options?: Omit<RenderOptions, 'wrapper'> & { openSession?: (id: string) => void }): RenderResult {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { openSession, ...rest } = options ?? {}
  return rtlRender(ui, {
    ...rest,
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          {openSession ? <SessionOpenContext.Provider value={openSession}>{children}</SessionOpenContext.Provider> : children}
        </MemoryRouter>
      </QueryClientProvider>
    ),
  })
}
