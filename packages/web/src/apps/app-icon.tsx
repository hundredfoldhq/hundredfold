import { createElement, useEffect, useId, useSyncExternalStore, type ComponentType } from 'react'
import { lookupIcon, Puzzle, type IconComponent } from '@/components/ui/icon'
import { authFetch } from '@/lib/auth'
import { cleanSvgIcon, ICON_MAX_BYTES, renderIcon, type IconNode } from './svg-clean'
import type { AppRow } from './types'

/**
 * An app's icon (FR-027): its own `icon.svg`, cleaned and drawn inline in `currentColor`, else the named icon from the
 * dashboard's set, else a puzzle piece. The file is fetched once per app and kept; a change to the app fetches it again.
 */
type Entry = { state: 'loading' } | { state: 'ready'; icon: IconNode | null }

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
/** Bumped on every settle, so a snapshot read is a stable number rather than a fresh object. */
let revision = 0

function settle(id: string, entry: Entry): void {
  entries.set(id, entry)
  revision += 1
  for (const listener of [...listeners]) listener()
}

async function load(id: string): Promise<void> {
  settle(id, { state: 'loading' })
  try {
    const response = await authFetch(`/api/apps/${encodeURIComponent(id)}/icon.svg`)
    if (!response.ok) return settle(id, { state: 'ready', icon: null })
    const source = await response.text()
    settle(id, { state: 'ready', icon: source.length > ICON_MAX_BYTES * 4 ? null : cleanSvgIcon(source) })
  } catch {
    settle(id, { state: 'ready', icon: null })
  }
}

/** Asks for the icon once; a second ask while it is loading or kept does nothing. */
export function ensureAppIcon(id: string): void {
  if (!entries.has(id)) void load(id)
}

/** Reads the icon again, for an app that changed. The old drawing stays until the new one is there. */
export function refreshAppIcon(id: string): void {
  if (!entries.has(id)) return
  void authFetch(`/api/apps/${encodeURIComponent(id)}/icon.svg`)
    .then(async (response) => settle(id, { state: 'ready', icon: response.ok ? cleanSvgIcon(await response.text()) : null }))
    .catch(() => undefined)
}

/** For a change that names no app: every icon that has been asked for may be the one. */
export function refreshAllAppIcons(): void {
  for (const id of [...entries.keys()]) refreshAppIcon(id)
}

export function forgetAppIcon(id: string): void {
  if (entries.delete(id)) revision += 1
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The cleaned icon, or null while there is none (loading, absent, or refused). */
export function useAppSvgIcon(id: string, wanted: boolean): IconNode | null {
  useSyncExternalStore(subscribe, () => revision, () => 0)
  useEffect(() => {
    if (wanted) ensureAppIcon(id)
  }, [id, wanted])
  if (!wanted) return null
  const entry = entries.get(id)
  return entry?.state === 'ready' ? entry.icon : null
}

/** Test-only. */
export function clearAppIcons(): void {
  entries.clear()
  revision += 1
  for (const listener of [...listeners]) listener()
}

interface GlyphProps { size?: number | string; className?: string }

const components = new Map<string, IconComponent>()

/**
 * The icon component for an app: stable for the same app and icon, so a rail row that holds it is not remounted when
 * the list is read again. It takes the props the built-in icons take (`size`, `className`).
 */
export function appIconComponent(row: Pick<AppRow, 'id' | 'icon'>): IconComponent {
  const key = `${row.id}\u0000${row.icon.svg ? 'svg' : ''}\u0000${row.icon.name ?? ''}`
  const kept = components.get(key)
  if (kept) return kept
  const fallback: IconComponent = (row.icon.name ? lookupIcon(row.icon.name) : undefined) ?? Puzzle
  const component = function AppIconGlyph({ size = 16, className, ...rest }: GlyphProps) {
    const prefix = `app-icon-${useId().replace(/[^A-Za-z0-9_-]/g, '')}-`
    const icon = useAppSvgIcon(row.id, row.icon.svg)
    if (!icon) return createElement(fallback as ComponentType<GlyphProps>, { size, className, ...rest })
    return renderIcon(icon, size, prefix, { className, 'data-slot': 'icon', 'data-app-icon': row.id, ...rest })
  } as IconComponent
  components.set(key, component)
  return component
}
