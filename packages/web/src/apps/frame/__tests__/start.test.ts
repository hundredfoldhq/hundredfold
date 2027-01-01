import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FromFrame, ToFrame } from '../protocol'

/** The app's module body, run where its evaluated source would be: a blob cannot be imported here. */
const app = vi.hoisted(() => ({ body: () => ({}) as Record<string, unknown> }))
vi.mock('../../rewrite', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../rewrite')>()),
  appImportMap: () => ({}),
  evaluate: async () => app.body(),
}))
// It locks the window's dialogs for good, and the test's window has to be taken down. frame.test.tsx covers it.
vi.mock('../runtime/dialogs', () => ({ nameDialogs: () => undefined }))

const { start } = await import('../runtime/start')

const own = Object.getOwnPropertyDescriptors(window)

afterEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) Object.defineProperty(window, name, own[name]!)
})

describe('an app’s frame, as it starts', () => {
  it('has the app’s storage before any of its code runs, and passes on what it writes', async () => {
    document.body.innerHTML = '<div id="root"></div>'
    const sent: FromFrame[] = []
    const port = { postMessage: (message: FromFrame) => void sent.push(message) } as unknown as MessagePort
    let found: unknown[] = []
    app.body = () => {
      found = [localStorage.getItem('count'), sessionStorage.getItem('tab'), document.cookie]
      localStorage.setItem('count', '3')
      return { commands: [{ id: 'go', run: () => undefined }] }
    }
    start(port)
    const tell = (message: ToFrame) => port.onmessage!(new MessageEvent('message', { data: message }))
    tell({
      type: 'load', appId: 'meal-prep', name: 'Meal prep', source: '', task: { kind: 'command', commandId: 'go' }, inNote: false,
      state: {} as never, look: { attributes: [], bodyClass: '', sheets: [], css: [] }, keys: { strokes: [], platform: 'other' }, storage: { local: [['count', '2']], session: [['tab', 'a']] },
    })
    await vi.waitFor(() => expect(sent).toContainEqual({ type: 'loaded' }))
    expect(found).toEqual(['2', 'a', ''])
    expect(sent).toContainEqual({ type: 'storage', change: { area: 'local', key: 'count', value: '3' } })
    tell({ type: 'storage', change: { area: 'local', key: 'count', value: '4' } })
    expect(localStorage.getItem('count')).toBe('4')
  })
})
