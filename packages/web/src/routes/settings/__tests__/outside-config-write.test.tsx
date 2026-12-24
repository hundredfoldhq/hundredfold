import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Config } from '../config-shape'
import { CONFIG_COMMIT_DEBOUNCE_MS, useConfigCommit } from '../use-config-commit'

/* An app's switch and settings are written by their own route, into the file the Settings page holds open. The page's next
 * edit must carry that write and its revision; a change somebody else made must still be refused. */

const file = vi.hoisted(() => ({ config: {} as Record<string, unknown>, revision: 1 }))
const api = vi.hoisted(() => ({ getConfig: vi.fn(), updateConfig: vi.fn(), savePortal: vi.fn() }))
vi.mock('@/lib/api', () => ({ api }))

const change = (next: Record<string, unknown>) => {
  file.config = { ...file.config, ...next }
  file.revision += 1
}
const turnOff = async () => change({ apps: { disabled: ['pot'] } })
const pastTheWindow = () => act(async () => void (await vi.advanceTimersByTimeAsync(CONFIG_COMMIT_DEBOUNCE_MS + 50)))

function page() {
  const onConflict = vi.fn()
  const doc = { current: file.config as Config }
  const { result } = renderHook(() => useConfigCommit({ blocker: () => null, outgoing: (document) => ({ document, written: () => {} }), onSaved: () => {}, onConflict, onSectionWritten: (merge) => (doc.current = merge(doc.current)) }))
  act(() => result.current.adoptRevision(String(file.revision)))
  const edit = (next: Record<string, unknown>) => act(() => {
    doc.current = { ...doc.current, ...next } as Config
    result.current.commit(doc.current)
  })
  /** Writes started together. */
  const outside = (...writes: Array<() => Promise<unknown>>) => act(async () => void (await Promise.allSettled(writes.map((write) => result.current.aroundWrite('apps', write)))))
  const brand = (patch: Record<string, string>) => result.current.savePortal(patch)
  const settle = () => result.current.settle()
  return { edit, outside, brand, settle, onConflict }
}

beforeEach(() => {
  vi.useFakeTimers()
  file.config = { navigation: { sidebar: [] }, apps: {} }
  file.revision = 1
  api.getConfig.mockReset().mockImplementation(async () => ({ config: structuredClone(file.config), revision: String(file.revision) }))
  api.updateConfig.mockReset().mockImplementation(async (next: Record<string, unknown>, revision: string) => {
    if (revision !== String(file.revision)) throw Object.assign(new Error('changed on disk'), { code: 'CONFIG_CONFLICT' })
    change(next)
    return { revision: String(file.revision) }
  })
  api.savePortal.mockReset().mockImplementation(async (patch: Record<string, unknown>, revision: string) => {
    if (revision !== String(file.revision)) throw Object.assign(new Error('changed on disk'), { code: 'CONFIG_CONFLICT' })
    const portal = { ...(file.config.portal as object), ...patch }
    change({ portal })
    return { portal, revision: String(file.revision) }
  })
})

describe('a write to the config beside the Settings page', () => {
  it('is carried by the next edit, which is saved', async () => {
    const { edit, outside, onConflict } = page()
    await outside(turnOff)
    edit({ navigation: { sidebar: ['todos'] } })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toEqual({ navigation: { sidebar: ['todos'] }, apps: { disabled: ['pot'] } })
  })

  it('keeps an edit still waiting, and one made while it runs', async () => {
    const { edit, outside, onConflict } = page()
    edit({ logging: { level: 'debug' } })
    await outside(async () => {
      edit({ navigation: { sidebar: ['cron'] } })
      await vi.advanceTimersByTimeAsync(CONFIG_COMMIT_DEBOUNCE_MS + 50)
      expect(api.updateConfig).not.toHaveBeenCalled()
      await turnOff()
    })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toEqual({ logging: { level: 'debug' }, navigation: { sidebar: ['cron'] }, apps: { disabled: ['pot'] } })
  })

  it.each([['alone', false], ['with an edit still waiting', true]])('is followed at once by a Branding save made while it runs, %s', async (_, editWaiting) => {
    const { edit, outside, brand, onConflict } = page()
    let saved: Promise<unknown> = Promise.resolve()
    await outside(async () => {
      if (editWaiting) edit({ logging: { level: 'debug' } })
      saved = brand({ portalName: 'Borealis' })
      await turnOff()
      expect(api.savePortal).not.toHaveBeenCalled()
    })
    await expect(saved).resolves.toEqual({ portalName: 'Borealis' })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toEqual({
      navigation: { sidebar: [] }, apps: { disabled: ['pot'] }, portal: { portalName: 'Borealis' }, ...(editWaiting ? { logging: { level: 'debug' } } : {}),
    })
  })

  it('goes through after a Branding save on the wire, and keeps it', async () => {
    const { edit, outside, brand, onConflict } = page()
    const land = api.savePortal.getMockImplementation()!
    api.savePortal.mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return land(...args)
    })
    const saved = brand({ portalName: 'Borealis' })
    const write = vi.fn(async () => {
      expect(file.config.portal).toEqual({ portalName: 'Borealis' })
      await turnOff()
    })
    const written = outside(write)
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)))
    expect(api.savePortal).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
    await act(async () => void (await vi.advanceTimersByTimeAsync(150)))
    await written
    await saved
    edit({ logging: { level: 'debug' } })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toMatchObject({ portal: { portalName: 'Borealis' }, apps: { disabled: ['pot'] }, logging: { level: 'debug' } })
  })

  it('runs after another, not beside it, and lets edits go on when it fails', async () => {
    const { edit, outside, onConflict } = page()
    await outside(turnOff, async () => change({ apps: { disabled: ['pot', 'pan'] } }))
    await outside(async () => { throw new Error('refused') })
    edit({ logging: { level: 'debug' } })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toMatchObject({ logging: { level: 'debug' }, apps: { disabled: ['pot', 'pan'] } })
  })

  it('is waited for, with the edit it holds back, by whoever needs the file to be current', async () => {
    const { edit, outside, settle } = page()
    const seen: unknown[] = []
    let landed: Promise<unknown> = Promise.resolve()
    await outside(async () => {
      edit({ navigation: { sidebar: ['cron'] } })
      landed = settle().then((saved) => seen.push(saved, structuredClone(file.config)))
      await Promise.resolve()
      expect(seen).toEqual([])
      await turnOff()
    })
    await act(async () => void (await landed))
    expect(seen).toEqual([true, { navigation: { sidebar: ['cron'] }, apps: { disabled: ['pot'] } }])
  })

  it('is taken when it lands but its answer is lost', async () => {
    const { edit, outside, onConflict } = page()
    await outside(async () => {
      await turnOff()
      throw new Error('network')
    })
    edit({ logging: { level: 'debug' } })
    await pastTheWindow()
    expect(onConflict).not.toHaveBeenCalled()
    expect(file.config).toMatchObject({ logging: { level: 'debug' }, apps: { disabled: ['pot'] } })
  })

  it('does not hide a hand edit made while it runs', async () => {
    const { edit, outside, onConflict } = page()
    await outside(async () => {
      change({ notesEnabled: true })
      await turnOff()
    })
    edit({ navigation: { sidebar: ['todos'] } })
    await pastTheWindow()
    expect(onConflict).toHaveBeenCalledOnce()
    expect(file.config).toEqual({ notesEnabled: true, navigation: { sidebar: [] }, apps: { disabled: ['pot'] } })
  })

  it('does not hide a hand edit made since the page was read', async () => {
    const { edit, outside, onConflict } = page()
    change({ logging: { level: 'error' } })
    await outside(turnOff)
    edit({ navigation: { sidebar: ['todos'] } })
    await pastTheWindow()
    expect(onConflict).toHaveBeenCalledOnce()
    expect(file.config).toMatchObject({ logging: { level: 'error' }, navigation: { sidebar: [] } })
  })
})
