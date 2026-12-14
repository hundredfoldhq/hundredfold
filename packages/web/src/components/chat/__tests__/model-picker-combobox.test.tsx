import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import axe from 'axe-core'
import type { EnginesResponse } from '@/lib/api'
import { ModelSelectorRow, type SelectorValue } from '../model-selector-row'

// The model picker holds a search field, so it is a combobox over a listbox: a menu may hold only menu items.

beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  const proto = Element.prototype as unknown as Record<string, unknown>
  proto.scrollIntoView ??= () => {}
})

const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'claude-flag',
      models: [
        { id: 'opus', label: 'Opus 4.8', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
        { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
        { id: 'claude-haiku-4-5', label: 'Haiku 4.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
      ],
    },
    codex: {
      name: 'codex', available: true, defaultModel: 'gpt-5.5', effortMechanism: 'codex-config',
      models: [{ id: 'gpt-5.5', label: 'GPT-5.5', supportsEffort: false, effortLevels: [] }],
    },
  },
}

vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => ({ data: REG, isLoading: false }) }
})

function Harness({ onChange }: { onChange?: (v: SelectorValue) => void }) {
  const [val, setVal] = useState<SelectorValue>({ engine: 'claude', model: 'opus', effortLevel: 'medium' })
  return (
    <>
      <ModelSelectorRow mode="new" value={val} onChange={(v) => { setVal(v); onChange?.(v) }} />
      <button type="button">Elsewhere</button>
    </>
  )
}

function renderPicker(onChange?: (v: SelectorValue) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><Harness onChange={onChange} /></QueryClientProvider>)
}

const trigger = () => screen.getByRole('button', { name: /model and effort/i })

async function open() {
  await userEvent.click(trigger())
  const field = await screen.findByRole('combobox', { name: 'Search models' })
  // The field takes focus when the picker opens on a fine pointer; make it so in a jsdom with no pointer media.
  field.focus()
  return field
}

describe('the model picker is a combobox with a listbox', () => {
  it('has no accessibility findings when open', async () => {
    renderPicker()
    await open()
    const surface = await screen.findByRole('dialog', { name: 'Model and effort' })
    const result = await axe.run(surface.parentElement!, { rules: { 'color-contrast': { enabled: false } } })
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`)).toEqual([])
  })

  it('has no accessibility findings on the engine panel or with a search that matches nothing', async () => {
    renderPicker()
    const field = await open()
    await userEvent.type(field, 'zzz-nothing')
    const surface = await screen.findByRole('dialog', { name: 'Model and effort' })
    expect((await axe.run(surface.parentElement!, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
    expect(field.getAttribute('aria-expanded')).toBe('false')
    await userEvent.clear(field)
    await userEvent.click(screen.getByRole('button', { name: /switch engine/i }))
    const panel = await screen.findByRole('dialog', { name: 'Model and effort' })
    expect((await axe.run(panel.parentElement!, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  })

  it('names the listbox from the field and marks the selected model', async () => {
    renderPicker()
    const field = await open()
    const list = screen.getByRole('listbox', { name: 'Models' })
    expect(field.getAttribute('aria-expanded')).toBe('true')
    expect(field.getAttribute('aria-controls')).toBe(list.id)
    expect(within(list).getAllByRole('option').map((o) => o.textContent)).toEqual(['Opus 4.8', 'Sonnet 4.6', 'Haiku 4.5'])
    expect(within(list).getByRole('option', { name: 'Opus 4.8' }).getAttribute('aria-selected')).toBe('true')
    expect(field.getAttribute('aria-activedescendant')).toBe(within(list).getByRole('option', { name: 'Opus 4.8' }).id)
  })

  it('filters the options as the field is typed in', async () => {
    renderPicker()
    const field = await open()
    await userEvent.type(field, 'haiku')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Haiku 4.5'])
    await userEvent.clear(field)
    await userEvent.type(field, 'nothing-here')
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('No models match')
  })

  it('moves the active option with the arrows while focus stays in the field, and Enter picks it', async () => {
    const onChange = vi.fn()
    renderPicker(onChange)
    const field = await open()
    const options = screen.getAllByRole('option')
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(field)
    expect(field.getAttribute('aria-activedescendant')).toBe(options[1].id)
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(field.getAttribute('aria-activedescendant')).toBe(options[2].id)
    await userEvent.keyboard('{ArrowUp}')
    expect(field.getAttribute('aria-activedescendant')).toBe(options[1].id)
    await userEvent.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude', model: 'claude-sonnet-4-6' }))
    // A pick closes the picker.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('picks the first match of a filtered list with Enter', async () => {
    const onChange = vi.fn()
    renderPicker(onChange)
    const field = await open()
    await userEvent.type(field, 'haiku{Enter}')
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-4-5' }))
  })

  it('picks the option that is clicked', async () => {
    const onChange = vi.fn()
    renderPicker(onChange)
    await open()
    await userEvent.click(screen.getByRole('option', { name: 'Haiku 4.5' }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-haiku-4-5' }))
  })

  it('closes on Escape and returns focus to the trigger', async () => {
    renderPicker()
    await open()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(trigger()))
  })

  it('goes to the engine list and back, with focus in each panel', async () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query.includes('fine'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
    try {
      renderPicker()
      await open()
      await userEvent.click(screen.getByRole('button', { name: /switch engine/i }))
      const back = await screen.findByRole('button', { name: 'Back' })
      await waitFor(() => expect(document.activeElement).toBe(back))
      expect(screen.getByRole('button', { name: 'Codex' })).toBeTruthy()
      await userEvent.click(back)
      const field = await screen.findByRole('combobox', { name: 'Search models' })
      await waitFor(() => expect(document.activeElement).toBe(field))
    } finally {
      window.matchMedia = original
    }
  })

  it('does not put the cursor in the field on a touch screen, including after Back', async () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query.includes('coarse'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
    try {
      renderPicker()
      await userEvent.click(trigger())
      const field = await screen.findByRole('combobox', { name: 'Search models' })
      expect(document.activeElement).not.toBe(field)
      await userEvent.click(screen.getByRole('button', { name: /switch engine/i }))
      await userEvent.click(await screen.findByRole('button', { name: 'Back' }))
      await screen.findByRole('combobox', { name: 'Search models' })
      expect(document.activeElement).not.toBe(screen.getByRole('combobox', { name: 'Search models' }))
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    } finally {
      window.matchMedia = original
    }
  })
})
