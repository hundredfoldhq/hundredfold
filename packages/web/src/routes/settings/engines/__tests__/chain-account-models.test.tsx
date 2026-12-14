import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import '@/test/preload-menus'
import type { EnginesResponse } from '@/lib/api'
import { AccountLabelsContext } from '@/hooks/account-labels'
import { ChainModelSelect } from '../chain-model-select'

/* An opencode link's model select offers the account models the registry lists as
 * `<provider>/<model>` with `account` set, each badged by its account. */

const model = (id: string, label: string, account?: string) => ({ id, label, supportsEffort: false, effortLevels: [], ...(account ? { account } : {}) })

function registry(models: ReturnType<typeof model>[]): EnginesResponse {
  return { default: 'opencode', engines: { opencode: { name: 'opencode', available: true, defaultModel: models[0].id, effortMechanism: 'none', models } } } as EnginesResponse
}

async function open(reg: EnginesResponse, value = '', onChange = vi.fn(), labels: Record<string, string> = {}) {
  render(<AccountLabelsContext.Provider value={labels}><ChainModelSelect registry={reg} engine="opencode" value={value} noModelText="Engine default" ariaLabel="Model" onChange={onChange} /></AccountLabelsContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: /^Model/ }))
  await screen.findByRole('listbox')
  return onChange
}

describe('chain model select with opencode accounts', () => {
  it('badges an account model with its account and picks it by its provider/model id', async () => {
    const onChange = await open(registry([
      model('opencode-go/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'go-a'),
      model('opencode-go-b/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', 'go-b'),
      model('opencode/big-pickle', 'Big Pickle'),
    ]))

    const badges = Array.from(document.querySelectorAll('[data-account-badge]')).map((b) => b.textContent)
    expect(badges).toEqual(['go-a', 'go-b'])
    const rows = screen.getAllByRole('option')
    expect(within(rows[2]).getByText('opencode')).toBeTruthy()   // no account: the provider badge, as before

    fireEvent.click(rows[1])
    expect(onChange).toHaveBeenCalledWith('opencode-go-b/deepseek-v4.1-flash')
  })

  it('finds an account model by its account name in the search', async () => {
    await open(registry([model('opencode-go/a', 'Alpha', 'go-a'), model('opencode-go-b/a', 'Alpha', 'workspace-two')]))
    fireEvent.change(screen.getByRole('combobox', { name: 'Search models' }), { target: { value: 'workspace-two' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  it('renders a registry with no accounts exactly as before: provider badges, no account badge', async () => {
    await open(registry([model('opencode-go/a', 'Alpha'), model('opencode/b', 'Beta')]))
    expect(document.querySelector('[data-account-badge]')).toBeNull()
    expect(screen.getByText('opencode go')).toBeTruthy()
  })

  it('badges and searches by the account label when config gives one, and by name otherwise', async () => {
    await open(registry([model('opencode-go/a', 'Alpha', 'go-a'), model('opencode-go-b/a', 'Alpha', 'go-b')]), '', vi.fn(), { 'go-b': 'Go (second workspace)' })
    expect(Array.from(document.querySelectorAll('[data-account-badge]')).map((b) => b.textContent)).toEqual(['go-a', 'Go (second workspace)'])
    fireEvent.change(screen.getByRole('combobox', { name: 'Search models' }), { target: { value: 'second' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.change(screen.getByRole('combobox', { name: 'Search models' }), { target: { value: 'go-b' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
  })

  it('does not read an Object.prototype member as the label of an account named like one', async () => {
    await open(registry([model('p/a', 'Alpha', 'constructor')]))
    expect(document.querySelector('[data-account-badge]')?.textContent).toBe('constructor')
  })
})
