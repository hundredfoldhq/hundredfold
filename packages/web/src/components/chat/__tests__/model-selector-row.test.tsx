import "@/test/preload-menus"
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import type { EnginesResponse } from '@/lib/api'
// ModelSelectorRow calls useQueryClient() (for refreshModels), so renders must
// be wrapped in a QueryClientProvider — otherwise the hook throws on mount.
const engines = () => within(screen.getByRole('group', { name: 'Engines' }))

function renderRow(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

// jsdom lacks several DOM APIs Radix (and the in-place panel transition) rely on.
// matchMedia → reduced-motion = true, so panels swap instantly (no rAF needed).
beforeAll(() => {
  const g = globalThis as unknown as { ResizeObserver?: unknown }
  if (!g.ResizeObserver) {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  const proto = Element.prototype as unknown as Record<string, unknown>
  if (!proto.scrollIntoView) proto.scrollIntoView = () => {}
  if (!proto.hasPointerCapture) proto.hasPointerCapture = () => false
  if (!proto.setPointerCapture) proto.setPointerCapture = () => {}
  if (!proto.releasePointerCapture) proto.releasePointerCapture = () => {}
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList
  }
})

const REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'claude-flag',
      models: [
        { id: 'opus', label: 'Opus 4.8', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
        { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
      ],
    },
    antigravity: {
      name: 'antigravity', available: true, defaultModel: 'gemini-3-flash-preview', effortMechanism: 'none',
      models: [{ id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash', supportsEffort: false, effortLevels: [] }],
    },
    codex: {
      name: 'codex', available: true, defaultModel: 'gpt-5.5', effortMechanism: 'codex-config',
      models: [{ id: 'gpt-5.5', label: 'GPT-5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], contextWindow: 258400 }],
    },
  },
}

// A claude entry with a featured set (opus/sonnet/fable) plus two non-featured
// concrete ids — exercises the collapsed/expand picker behaviour.
const FEATURED_REG: EnginesResponse = {
  default: 'claude',
  engines: {
    claude: {
      name: 'claude', available: true, defaultModel: 'opus', effortMechanism: 'claude-flag',
      models: [
        { id: 'opus', label: 'Opus (Latest)', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], featured: true },
        { id: 'sonnet', label: 'Sonnet (Latest)', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], featured: true },
        { id: 'fable', label: 'Fable (Latest)', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], featured: true },
        { id: 'claude-opus-4-8', label: 'Opus 4.8', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
        { id: 'claude-haiku-4-5', label: 'Haiku 4.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'] },
      ],
    },
  },
}

// opencode's catalog is the whole provider surface: hundreds of models whose ids
// are `provider/model`. The picker must not render them all — this stands in for
// that shape with one row per provider.
const OPENCODE_REG: EnginesResponse = {
  default: 'opencode',
  engines: {
    opencode: {
      name: 'opencode', available: true, defaultModel: 'opencode-go/deepseek-v4.1-flash', effortMechanism: 'none',
      models: [
        'opencode-go/deepseek-v4.1-flash',
        'opencode-go/glm-5.3',
        'opencode-go/kimi-k3',
        'opencode-go/qwen3.8-max',
        'opencode-go/minimax-m3',
        'opencode-go/grok-4.7',
        'openai/gpt-5.5',
        'openai/gpt-6-astra',
        'openrouter/meta-llama/llama-4',
        'openrouter/deepseek/deepseek-r1',
        'opencode/big-pickle',
        'opencode/space-bunny-free',
      ].map((id) => ({ id, label: id.slice(id.indexOf('/') + 1), supportsEffort: false, effortLevels: [] })),
    },
  },
}

// Mutable holder so a test can swap the registry the mocked hook returns.
const regHolder: { current: EnginesResponse } = { current: REG }

// Mock only the query hook; keep the real pure helpers.
vi.mock('@/hooks/use-model-registry', async (importActual) => {
  const actual = await importActual<typeof import('@/hooks/use-model-registry')>()
  return { ...actual, useModelRegistry: () => ({ data: regHolder.current, isLoading: false }) }
})

import { ModelSelectorRow, selectionLine } from '../model-selector-row'
import type { SelectorValue } from '../model-selector-row'

/** Controlled harness so onChange propagates back into `value` (the real wiring). */
function Harness({
  initial,
  onChange,
  mode = 'new',
}: {
  initial: SelectorValue
  onChange?: (v: SelectorValue) => void
  mode?: 'new' | 'existing'
}) {
  const [val, setVal] = useState<SelectorValue>(initial)
  return (
    <ModelSelectorRow
      mode={mode}
      value={val}
      onChange={(v) => {
        setVal(v)
        onChange?.(v)
      }}
    />
  )
}

function openMenu() {
  const chip = screen.getByRole('button', { name: /model and effort/i })
  fireEvent.click(chip)
}

describe('selectionLine', () => {
  it('names the model by its label with the chosen effort, as the chip does', () => {
    expect(selectionLine(REG, { engine: 'claude', model: 'opus', effortLevel: 'high' })).toBe('Opus 4.8 · High')
    expect(selectionLine(REG, { engine: 'claude', model: 'claude-sonnet-4-6', effortLevel: 'medium' })).toBe('Sonnet 4.6 · Medium')
  })

  it('says "Default" for a model with effort levels and none chosen, and omits effort for one without', () => {
    expect(selectionLine(REG, { engine: 'claude', model: 'opus' })).toBe('Opus 4.8 · Default')
    expect(selectionLine(REG, { engine: 'antigravity', model: 'gemini-3-flash-preview' })).toBe('Gemini 3 Flash')
  })

  it('reads the registry default engine and model for a selection that has made no choice', () => {
    expect(selectionLine(REG, {})).toBe('Opus 4.8 · Default')
  })

  it('falls back to the bare model id, or "Model", until the registry has loaded', () => {
    expect(selectionLine(undefined, { model: 'opus', effortLevel: 'high' })).toBe('opus')
    expect(selectionLine(undefined, {})).toBe('Model')
  })
})

describe('ModelSelectorRow chip', () => {
  it('renders a single chip trigger labelled with the model + effort', () => {
    renderRow(<ModelSelectorRow mode="new" value={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} onChange={() => {}} />)
    const chip = screen.getByRole('button', { name: /model and effort/i })
    expect(chip).toBeTruthy()
    // Model label is always visible on the chip surface (effort is responsive).
    expect(screen.getByText('Opus 4.8')).toBeTruthy()
    expect(chip.getAttribute('aria-label')).toContain('Opus 4.8')
    expect(chip.getAttribute('aria-label')).toContain('High')
  })

  it('reflects the selected model on the chip', () => {
    renderRow(<ModelSelectorRow mode="new" value={{ engine: 'claude', model: 'claude-sonnet-4-6', effortLevel: 'medium' }} onChange={() => {}} />)
    expect(screen.getByText('Sonnet 4.6')).toBeTruthy()
  })

  it('omits effort from the chip label for effort-less engines (antigravity)', () => {
    renderRow(<ModelSelectorRow mode="new" value={{ engine: 'antigravity', model: 'gemini-3-flash-preview' }} onChange={() => {}} />)
    const chip = screen.getByRole('button', { name: /model and effort/i })
    expect(chip.getAttribute('aria-label')).toBe('Model and effort: Antigravity · Gemini 3 Flash')
  })

  it('shows "Default" for a session with no effort set, not a fabricated tier', () => {
    // The engine sends nothing and runs its own default (Muse Code's is `high`),
    // so the chip must not claim "Medium" from the model's level list.
    renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    const chip = screen.getByRole('button', { name: /model and effort/i })
    expect(chip.getAttribute('aria-label')).toBe('Model and effort: Claude · Own login · Opus 4.8 · Default')
  })

  it('labels the chip with the engine, the profile or "Own login" for claude, and the engine alone elsewhere', () => {
    const label = () => screen.getByRole('button', { name: /model and effort/i }).getAttribute('aria-label')
    const own = renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} onChange={() => {}} />)
    expect(label()).toBe('Model and effort: Claude · Own login · Opus 4.8 · High')
    own.unmount()
    const named = renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'claude', model: 'opus', effortLevel: 'high', profile: 'work' }} onChange={() => {}} />)
    expect(label()).toBe('Model and effort: Claude · work · Opus 4.8 · High')
    named.unmount()
    renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'antigravity', model: 'gemini-3-flash-preview', profile: 'work' }} onChange={() => {}} />)
    expect(label()).toBe('Model and effort: Antigravity · Gemini 3 Flash')
  })

  it('writes the engine and account under the model where asked, with the same accessible name', () => {
    renderRow(<ModelSelectorRow mode="existing" twoLine value={{ engine: 'claude', model: 'opus', effortLevel: 'high', profile: 'work' }} onChange={() => {}} />)
    const chip = screen.getByRole('button', { name: 'Model and effort: Claude · work · Opus 4.8 · High' })
    expect(chip.textContent).toBe('✦Opus 4.8 · High▾Claude · work')
  })

  it('drops effort first and then the profile on a narrow composer', () => {
    renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'claude', model: 'opus', effortLevel: 'high', profile: 'work' }} onChange={() => {}} />)
    const chip = screen.getByRole('button', { name: /model and effort/i })
    const effort = Array.from(chip.querySelectorAll('span')).find((n) => n.textContent === '· High')!
    const profile = screen.getByTestId('chip-profile')
    const widthOf = (n: Element) => Number(/@max-\[(\d+)px\]\/composer:hidden/.exec(n.className)?.[1])
    expect(widthOf(effort)).toBeGreaterThan(widthOf(profile))
    // The engine and the model never drop.
    expect(screen.getByTestId('chip-engine').className).not.toContain('hidden')
  })

  it('marks no effort pill when the session has no effort set', async () => {
    renderRow(<Harness mode="existing" initial={{ engine: 'claude', model: 'opus' }} />)
    openMenu()
    const row = await screen.findByTestId('effort-levels')
    const pressed = within(row).getAllByRole('button').map((b) => b.getAttribute('aria-pressed'))
    expect(pressed.length).toBeGreaterThan(0)
    expect(pressed).not.toContain('true')
  })

  it('renders nothing extra (one trigger) — engine/model/effort all live in one dropdown', () => {
    renderRow(<ModelSelectorRow mode="existing" value={{ engine: 'claude', model: 'opus' }} onChange={() => {}} />)
    // The old inline Engine/Model/Effort buttons are gone; just the chip remains.
    expect(screen.queryByRole('button', { name: 'Engine' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
  })
})

describe('ModelSelectorRow in-place engine panel', () => {
  it('"Switch engine…" transitions the SAME surface to the engine panel (no second menu)', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()

    // Main panel: model list is visible, engine "Back" control is not.
    expect(await screen.findByRole('option', { name: /opus 4\.8/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^back$/i })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /switch engine/i }))

    // Engine panel: every engine listed + a Back control — all within ONE menu.
    expect(await screen.findByRole('button', { name: /^back$/i })).toBeTruthy()
    expect(engines().getByRole('button', { name: /antigravity/i })).toBeTruthy()
    expect(engines().getByRole('button', { name: /codex/i })).toBeTruthy()
    // Exactly one menu surface — proves it isn't a nested/second menu.
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    // The model radio list is no longer mounted while on the engine panel.
    expect(screen.queryByRole('option', { name: /opus 4\.8/i })).toBeNull()
  })

  it('"Switch engine…" row does not include every engine name in the button label', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()

    const item = await screen.findByRole('button', { name: /^switch engine…$/i })
    expect(item.textContent).toBe('Switch engine…')
    expect(screen.queryByRole('button', { name: /switch engine.*codex/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /switch engine.*antigravity/i })).toBeNull()
  })

  it('Back returns to the model/effort panel', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await screen.findByRole('button', { name: /^back$/i }))

    // Back on the main panel: model list returns, engine list/Back gone.
    expect(await screen.findByRole('option', { name: /opus 4\.8/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^back$/i })).toBeNull()
  })

  it('selecting an engine auto-returns to main, reflects the new engine models, and fires onChange', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /codex/i }))

    // onChange fired with the new engine + its default model (cascade preserved).
    expect(onChange).toHaveBeenCalledWith({ engine: 'codex', model: 'gpt-5.5', effortLevel: 'high' })
    // Auto-returned to the main panel (Back gone) now showing codex's model
    // (the menu is modal while open, so the chip itself isn't queryable here).
    expect(await screen.findByRole('option', { name: /gpt-5\.5/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^back$/i })).toBeNull()
  })

  it('effort selection callback still fires (engine/model preserved)', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'low' }))
    expect(onChange).toHaveBeenCalledWith({ engine: 'claude', model: 'opus', effortLevel: 'low' })
  })

  it('uses a scrollable effort row for long effort sets', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    const row = await screen.findByTestId('effort-levels')
    expect(row.className).toContain('overflow-x-auto')
    expect(screen.getByRole('button', { name: 'xhigh' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'max' })).toBeTruthy()
  })

  it('model selection callback still fires (effort clamped to a valid level)', async () => {
    const onChange = vi.fn()
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} onChange={onChange} />)
    openMenu()
    fireEvent.click(await screen.findByRole('option', { name: /sonnet 4\.6/i }))
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ engine: 'claude', model: 'claude-sonnet-4-6' }))
  })

  it('existing-chat can switch engines in-place', async () => {
    const onChange = vi.fn()
    renderRow(
      <ModelSelectorRow
        mode="existing"
        value={{ engine: 'claude', model: 'opus', effortLevel: 'high' }}
        onChange={onChange}
      />,
    )
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /codex/i }))
    expect(onChange).toHaveBeenCalledWith({ engine: 'codex', model: 'gpt-5.5', effortLevel: 'high' })
  })
})

describe('ModelSelectorRow featured / expand', () => {
  beforeEach(() => {
    regHolder.current = FEATURED_REG
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })
  afterEach(() => {
    regHolder.current = REG
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })

  it('collapsed: shows exactly the featured models, hiding the rest behind "More models…"', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    await screen.findByRole('option', { name: /opus \(latest\)/i })

    const radios = screen.getAllByRole('option')
    expect(radios.map((r) => r.textContent)).toEqual(['Opus (Latest)', 'Sonnet (Latest)', 'Fable (Latest)'])
    // The two non-featured concrete ids are not listed while collapsed.
    expect(screen.queryByRole('option', { name: /opus 4\.8/i })).toBeNull()
    expect(screen.queryByRole('option', { name: /haiku 4\.5/i })).toBeNull()
    // Expand affordance names the hidden count.
    expect(screen.getByRole('button', { name: /more models \(2\)/i })).toBeTruthy()
  })

  it('expanded: "More models…" reveals the full registry and swaps to "Show fewer"', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /more models/i }))

    // All five models now listed.
    const radios = screen.getAllByRole('option')
    expect(radios).toHaveLength(5)
    expect(screen.getByRole('option', { name: /opus 4\.8/i })).toBeTruthy()
    expect(screen.getByRole('option', { name: /haiku 4\.5/i })).toBeTruthy()
    // Toggle flips to collapse.
    expect(screen.getByRole('button', { name: /show fewer/i })).toBeTruthy()
  })

  it('include-current-always: a non-featured pinned model still shows collapsed', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'claude-haiku-4-5', effortLevel: 'medium' }} />)
    openMenu()
    await screen.findByRole('option', { name: /haiku 4\.5/i })

    const radios = screen.getAllByRole('option')
    // 3 featured + the current (non-featured) haiku = 4; only opus-4-8 stays hidden.
    expect(radios.map((r) => r.textContent)).toEqual([
      'Opus (Latest)', 'Sonnet (Latest)', 'Fable (Latest)', 'Haiku 4.5',
    ])
    expect(screen.getByRole('button', { name: /more models \(1\)/i })).toBeTruthy()
  })

  it('persists the expand choice across remounts (localStorage)', async () => {
    const { unmount } = renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    fireEvent.click(await screen.findByRole('button', { name: /more models/i }))
    expect(screen.getAllByRole('option')).toHaveLength(5)
    unmount()

    // Fresh mount reads the persisted pref — full list without re-expanding.
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    expect(await screen.findByRole('button', { name: /show fewer/i })).toBeTruthy()
    expect(screen.getAllByRole('option')).toHaveLength(5)
  })

  it('engines with no featured marking keep the full list (no expand affordance)', async () => {
    regHolder.current = REG // claude entry here has no featured flags
    renderRow(<Harness initial={{ engine: 'claude', model: 'opus', effortLevel: 'high' }} />)
    openMenu()
    await screen.findByRole('option', { name: /opus 4\.8/i })
    expect(screen.getAllByRole('option')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /more models/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /show fewer/i })).toBeNull()
  })
})

describe('ModelSelectorRow opencode catalog (search + provider labels)', () => {
  beforeEach(() => {
    regHolder.current = OPENCODE_REG
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })
  afterEach(() => {
    regHolder.current = REG
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })

  function openOpencode() {
    renderRow(<Harness initial={{ engine: 'opencode', model: 'opencode-go/deepseek-v4.1-flash' }} />)
    openMenu()
  }

  it('caps the rendered list at five rows instead of the whole catalog', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    expect(screen.getAllByRole('option')).toHaveLength(5)
    // The remaining seven are reachable, not silently dropped.
    expect(screen.getByRole('button', { name: /more models \(7\)/i })).toBeTruthy()
  })

  it('labels each row with its provider', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    // The five visible rows are the opencode-go block; the badge spells it out.
    expect(screen.getAllByText('opencode go')).toHaveLength(5)
  })

  it('always includes the selected model, even when it sits outside the short list', async () => {
    // deepseek-r1 is the 10th id, well past the first five — it must still show,
    // selected, rather than the picker hiding the model it is currently on.
    renderRow(<Harness initial={{ engine: 'opencode', model: 'openrouter/deepseek/deepseek-r1' }} />)
    openMenu()
    await screen.findAllByRole('option')
    const radios = screen.getAllByRole('option')
    expect(radios).toHaveLength(5)
    expect(radios[0].textContent).toContain('deepseek-r1')
    expect(radios[0].getAttribute('aria-selected')).toBe('true')
  })

  it('search filters the catalog to the matching short list', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'gpt' } })
    const radios = screen.getAllByRole('option')
    expect(radios.map((r) => r.textContent)).toEqual(['gpt-5.5openai', 'gpt-6-astraopenai'])
  })

  it('search matches on the provider name', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'openrouter' } })
    const radios = screen.getAllByRole('option')
    expect(radios).toHaveLength(2)
    expect(radios.every((r) => r.textContent?.includes('openrouter'))).toBe(true)
  })

  it('shows a no-match message when nothing matches', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'zzz-nope' } })
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByText(/no models match/i)).toBeTruthy()
  })

  it('clears the filter when the engine changes, so the new engine is not empty', async () => {
    // QA F1: an opencode search left the claude list rendered as empty
    // ("no models match") after a switch, because the query survived the change.
    regHolder.current = { default: 'opencode', engines: { ...OPENCODE_REG.engines, ...REG.engines } }
    renderRow(<Harness initial={{ engine: 'opencode', model: 'opencode-go/deepseek-v4.1-flash' }} />)
    openMenu()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'gpt' } })

    fireEvent.click(screen.getByRole('button', { name: /switch engine/i }))
    fireEvent.click(await engines().findByRole('button', { name: /claude/i }))

    // Claude's models are listed, not an empty no-match list, and the box is clear.
    expect(await screen.findByRole('option', { name: /opus 4\.8/i })).toBeTruthy()
    expect(screen.queryByText(/no models match/i)).toBeNull()
    expect((screen.getByLabelText('Search models') as HTMLInputElement).value).toBe('')
  })

  it('clears a stale filter on reopen', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    const box = screen.getByLabelText('Search models')
    fireEvent.change(box, { target: { value: 'kimi' } })
    // Escape bubbles out of the field and closes the menu.
    fireEvent.keyDown(box, { key: 'Escape' })

    openMenu()
    await screen.findAllByRole('option')
    expect((screen.getByLabelText('Search models') as HTMLInputElement).value).toBe('')
  })

  it('"Show N more" during a search does not persist the engine-wide expand pref', async () => {
    openOpencode()
    await screen.findAllByRole('option')
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'opencode-go' } })
    expect(screen.getAllByRole('option')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: /show 1 more/i }))
    expect(screen.getAllByRole('option')).toHaveLength(6)

    // Clearing the search restores the short list — not the full 12-model catalog
    // a persisted expand would have shown.
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: '' } })
    expect(screen.getAllByRole('option')).toHaveLength(5)
    const stored = localStorage.getItem('hundredfold-model-picker-expanded')
    expect(stored === null || !JSON.parse(stored).opencode).toBe(true)
  })
})

describe('ModelSelectorRow featured set larger than the short-list cap', () => {
  const SIX_FEATURED: EnginesResponse = {
    default: 'claude',
    engines: {
      claude: {
        name: 'claude', available: true, defaultModel: 'f0', effortMechanism: 'claude-flag',
        models: [
          ...Array.from({ length: 6 }, (_, i) => ({
            id: `f${i}`, label: `Featured ${i}`, supportsEffort: false, effortLevels: [], featured: true,
          })),
          { id: 'extra', label: 'Not featured', supportsEffort: false, effortLevels: [] },
        ],
      },
    },
  }

  beforeEach(() => {
    regHolder.current = SIX_FEATURED
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })
  afterEach(() => {
    regHolder.current = REG
    if (typeof localStorage !== 'undefined') localStorage.clear()
  })

  it('shows every featured model when collapsed — the cap applies only to no-featured engines', async () => {
    renderRow(<Harness initial={{ engine: 'claude', model: 'f0' }} />)
    openMenu()
    await screen.findAllByRole('option')
    expect(screen.getAllByRole('option')).toHaveLength(6)
    // Only the genuinely non-featured model hides.
    expect(screen.getByRole('button', { name: /more models \(1\)/i })).toBeTruthy()
  })
})
