import { useSyncExternalStore } from 'react'
import type { AppRow } from './types'

/**
 * The apps list as the dashboard last read it, held where code that is not a React render can reach it (a tab's title
 * and icon are asked for by the tab registry, which has no hooks). `useApps` writes it; everything else only reads.
 */
let rows: readonly AppRow[] = []
let loaded = false
const listeners = new Set<() => void>()

export function setAppDirectory(next: readonly AppRow[]): void {
  rows = next
  loaded = true
  for (const listener of [...listeners]) listener()
}

/**
 * The gateway cannot describe an app that fails to build, so its row says it has neither a page nor a panel and goes by
 * its id. What the app had when it last loaded is kept, in this tab, so its rail item stays and its open view can show
 * the error (research R13).
 */
export function keepViews(previous: readonly AppRow[], next: readonly AppRow[]): AppRow[] {
  return next.map((row) => {
    const before = row.status === 'error' && !row.hasPage && !row.hasPanel ? previous.find((old) => old.id === row.id) : undefined
    if (!before) return row
    return { ...row, name: before.name, hasPage: before.hasPage, hasPanel: before.hasPanel, icon: { ...row.icon, name: row.icon.name ?? before.icon.name } }
  })
}

export function appDirectory(): readonly AppRow[] {
  return rows
}

export function appDirectoryLoaded(): boolean {
  return loaded
}

export function appRow(id: string): AppRow | undefined {
  return rows.find((row) => row.id === id)
}

export function subscribeAppDirectory(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Every row, re-read whenever the list changes: for a surface that draws names the registry computes outside a render. */
export function useAppDirectory(): readonly AppRow[] {
  return useSyncExternalStore(subscribeAppDirectory, appDirectory, () => NO_ROWS)
}

const NO_ROWS: readonly AppRow[] = []

/** The row for `id`, re-read whenever the list changes. */
export function useAppRow(id: string): AppRow | undefined {
  return useSyncExternalStore(subscribeAppDirectory, () => appRow(id), () => undefined)
}

/** Test-only: forget what was read. */
export function clearAppDirectory(): void {
  rows = []
  loaded = false
  for (const listener of [...listeners]) listener()
}
