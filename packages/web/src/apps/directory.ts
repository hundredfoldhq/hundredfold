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
