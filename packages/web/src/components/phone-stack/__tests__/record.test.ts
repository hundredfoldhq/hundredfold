import { createBrowserRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { restoreStack, saveStack, seedHistory } from '../record'
import { locationOf, reduce } from '../stack'

const state = () => window.history.state as { usr: unknown; key: string; idx: number }

/** A fresh document at `path`: jsdom keeps one history for the file, so the entry is replaced with a bare one. */
function open(path: string, kept: unknown = null) {
  window.history.pushState(kept, '', path)
}

const popped = () => new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true }))

beforeEach(() => {
  window.sessionStorage.clear()
})

describe('the history React Router keeps', () => {
  // The seeding writes this shape by hand: if the router changes it, a cold start breaks.
  it('is { usr, key, idx } in history.state', async () => {
    open('/')
    const router = createBrowserRouter([{ path: '*', element: null }])
    expect(state().idx).toBe(0)
    await router.navigate('/cron', { state: { from: 'here' } })
    expect(state()).toEqual({ usr: { from: 'here' }, key: router.state.location.key, idx: 1 })
    router.dispose()
  })
})

describe('seedHistory', () => {
  it('writes the screens under a cold address, which the router then steps back through', async () => {
    open('/cron/job-1#part')
    const length = window.history.length
    expect(seedHistory(['/'])).toBe(true)
    expect(window.history.length).toBe(length + 2)
    expect(window.location.pathname + window.location.hash).toBe('/cron/job-1#part')
    expect(state().idx).toBe(2)

    const router = createBrowserRouter([{ path: '*', element: null }])
    expect(router.state.location.key).toBe(state().key)
    const kept = restoreStack(2, router.state.location.key)!
    expect(kept.map((screen) => screen.entries[0]!.location.pathname)).toEqual(['/', '/cron', '/cron/job-1'])

    for (const path of ['/cron', '/']) {
      const landed = popped()
      void router.navigate(-1)
      await landed
      expect(router.state.location.pathname).toBe(path)
      expect(state().idx).toBe(path === '/' ? 0 : 1)
    }
    router.dispose()
  })

  it('keeps the state the address was opened with', () => {
    open('/todos/ABC-1', { usr: { from: 'a link' }, key: 'k1', idx: 0 })
    seedHistory(['/', '/todos'])
    expect(state()).toEqual({ usr: { from: 'a link' }, key: 'k1', idx: 1 })
  })

  it('leaves a reload alone, which finds its stack', () => {
    open('/cron')
    seedHistory(['/'])
    const length = window.history.length
    expect(seedHistory(['/'])).toBe(false)
    expect(window.history.length).toBe(length)
  })

  it('leaves alone an address with nothing under it, and one outside the app', () => {
    for (const path of ['/', '/todos', '/invite?token=t']) {
      open(path)
      const length = window.history.length
      expect(seedHistory(['/', '/todos'])).toBe(false)
      expect(window.history.length).toBe(length)
    }
  })
})

describe('a new load over a kept stack', () => {
  it('is a cold start, whatever the entry it is given', () => {
    open('/')
    saveStack(reduce([], { type: 'POP', location: locationOf('/'), index: 0 }).stack)
    open('/cron/job-9')
    expect(seedHistory(['/'])).toBe(true)
    expect(restoreStack(2, 'default')!.map((screen) => screen.view)).toEqual(['chats', 'app:cron:/cron', 'app:cron:/cron/job-9'])
  })
})

describe('restoreStack', () => {
  const screen = (id: string, index: number) => ({ id, view: id, entries: [{ key: `k${index}`, index, location: { pathname: '/', search: '', hash: '', state: null, key: `k${index}` } }] })

  it('cuts the kept stack at the entry the page is on', () => {
    open('/')
    saveStack([screen('a', 0), screen('b', 1), screen('c', 2)])
    expect(restoreStack(1, 'k1')!.map((kept) => kept.id)).toEqual(['a', 'b'])
  })

  it('finds nothing for an entry it never had, for another address, or for something unreadable', () => {
    open('/')
    saveStack([screen('a', 0)])
    expect(restoreStack(0, 'other')).toBeNull()
    open('/cron')
    expect(restoreStack(0, 'k0')).toBeNull()
    open('/')
    window.sessionStorage.setItem('hundredfold-phone-stack', '{not json')
    expect(restoreStack(0, 'k0')).toBeNull()
  })
})
