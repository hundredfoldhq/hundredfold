import type { ComponentType } from 'react'
import { render, screen, waitFor, type RenderResult } from '@testing-library/react'
import { expect } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

/** The Settings sections drawn from the gateway's config (settings/page.tsx). */
export const CONFIG_SECTIONS = ['navigation', 'gateway', 'engines', 'sessions', 'connectors', 'cron', 'logging', 'voice'] as const

/** Settings opened on one section, as `/settings/<section>` opens it. */
export function renderSettingsAt(Page: ComponentType, section: string): RenderResult {
  return render(
    <MemoryRouter initialEntries={[`/settings/${section}`]}>
      <Page />
    </MemoryRouter>,
  )
}

/** Settings shows a section at a time: a check over "the whole page" runs over each config section in turn. */
export async function forEachConfigSection(Page: ComponentType, check: (section: string) => void | Promise<void>) {
  for (const section of CONFIG_SECTIONS) {
    const view = renderSettingsAt(Page, section)
    await waitFor(() => expect(screen.queryByText('Loading gateway config...')).toBeNull())
    await check(section)
    view.unmount()
  }
}
