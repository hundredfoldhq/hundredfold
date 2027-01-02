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

/** The stack a write was refused for, so that this document still has it. A reload is then a cold start. */
let unkept: Stack | null = null

export function saveStack(stack: Stack): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stack))
    unkept = null
  } catch {
    unkept = stack
  }
}

function storedStack(): Stack {
  if (unkept) return unkept
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '[]') as Stack
    return Array.isArray(stored) && stored.every((screen) => screen.entries?.length) ? stored : []
  } catch {
    return []
  }
}

/**
 * The kept stack as it stood at the history entry the page is on, or null when it was never in it. The address is
 * asked too: a new load in the same tab has the first entry's index and no key, as an earlier visit's had.
 */
export function restoreStack(index: number, key: string): Stack | null {
  const stored = storedStack()
  const { pathname, search } = window.location
  const entry = stored
    .flatMap((screen) => screen.entries)
    .find((candidate) => candidate.index === index && candidate.key === key && candidate.location.pathname === pathname && candidate.location.search === search)
  if (!entry) return null
  return reduce(stored, { type: 'POP', location: { ...entry.location, key }, index }).stack
}

const randomKey = () => Math.random().toString(36).slice(2, 10)

/** The entry the page is on, as the router would read it. */
function currentEntry(): Required<RouterHistoryState> & { counted: boolean } {
  const current = window.history.state as RouterHistoryState | null
  const counted = typeof current?.idx === 'number'
  // The key the router reads for an entry that has none.
  return { usr: current?.usr ?? null, key: current?.key ?? 'default', idx: counted ? current!.idx! : 0, counted }
}

/**
 * The cold start: the screens under the address the page is on are written into history, so that back leads through
 * them. Call it before the router is made, so that none of them is seen on the way. A reload, which finds its stack,
 * and an address with nothing under it are left alone. True when it wrote.
 */
export function seedHistory(barItems: readonly string[]): boolean {
  const { history, location } = window
  const { usr, key, idx: first, counted } = currentEntry()
  // An entry the router has never counted is a new load, whatever is kept.
  if (counted && restoreStack(first, key)) return false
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
  write('pushState', url, { usr, key, idx: first + parents.length })
  saveStack(stack)
  return true
}
