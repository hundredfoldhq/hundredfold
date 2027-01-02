/*
 * What a reload needs: the stack, kept in sessionStorage, and for an address opened cold the screens it would have
 * been reached through, written into history before the router starts.
 */
import { CODENAME } from '@hundredfold/codename'
import { matchAppRoute } from '@/lib/app-routes'
import { locationOf, parentsOf, reduce, type Stack } from './stack'

const STORAGE_KEY = `${CODENAME}-phone-stack`

/** The shape React Router keeps in `history.state`. A test pins it: the seeding writes it by hand. */
export interface RouterHistoryState {
  usr?: unknown
  key?: string
  idx?: number
}

export function saveStack(stack: Stack): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stack))
  } catch {
    // Full or unavailable: a reload is then a cold start.
  }
}

function storedStack(): Stack {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '[]') as Stack
    return Array.isArray(stored) && stored.every((screen) => screen.entries?.length) ? stored : []
  } catch {
    return []
  }
}

/** The kept stack as it stood at this history entry, or null when it was never in it. */
export function restoreStack(index: number, key: string): Stack | null {
  const stored = storedStack()
  const entry = stored.flatMap((screen) => screen.entries).find((candidate) => candidate.index === index && candidate.key === key)
  if (!entry) return null
  return reduce(stored, { type: 'POP', location: { ...entry.location, key }, index }).stack
}

const randomKey = () => Math.random().toString(36).slice(2, 10)

/**
 * The cold start: the screens under the address the page is on are written into history, so that back leads through
 * them. Call it before the router is made, so that none of them is seen on the way. A reload, which finds its stack,
 * and an address with nothing under it are left alone. True when it wrote.
 */
export function seedHistory(barItems: readonly string[]): boolean {
  const { history, location } = window
  const current = history.state as RouterHistoryState | null
  const first = typeof current?.idx === 'number' ? current.idx : 0
  // The key the router reads for an entry that has none.
  const key = current?.key ?? 'default'
  if (restoreStack(first, key)) return false
  if (!matchAppRoute(location.pathname)) return false
  const address = `${location.pathname}${location.search}`
  const parents = parentsOf(address, barItems)
  if (!parents.length) return false

  const url = `${address}${location.hash}`
  let stack: Stack = []
  const write = (method: 'pushState' | 'replaceState', target: string, state: Required<RouterHistoryState>) => {
    history[method](state, '', target)
    stack = reduce(stack, { type: 'PUSH', location: locationOf(target, state.usr, state.key), index: state.idx }).stack
  }
  parents.forEach((parent, step) => write(step ? 'pushState' : 'replaceState', parent, { usr: null, key: randomKey(), idx: first + step }))
  write('pushState', url, { usr: current?.usr ?? null, key, idx: first + parents.length })
  saveStack(stack)
  return true
}
