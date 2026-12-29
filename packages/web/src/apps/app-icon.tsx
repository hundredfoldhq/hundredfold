import { createElement, useEffect, useSyncExternalStore, type ComponentType, type CSSProperties } from 'react'
import { lookupIcon, Puzzle, type IconComponent } from '@/components/ui/icon'
import { authFetch } from '@/lib/auth'
import { cachedAppIcon, rememberAppIcon } from '@/lib/nav-cache'
import { cn } from '@/lib/utils'
import { appRow, useAppRow } from './directory'
import { iconImage, type IconImage } from './icon-image'
import type { AppRow } from './types'

/**
 * An app's icon (FR-027): its own `icon.svg`, drawn as a picture, else the named icon from the dashboard's set, else a
 * puzzle piece. The file is fetched once per app and kept; a change to the app fetches it again. Only an app that is on
 * has its file asked for, so a folder nobody has turned on draws nothing of its own, and turning an app off drops it.
 * The picture also outlives the page (nav-cache.ts): a cold start draws it at once and reads the file again once the
 * app list has said the app is still on.
 */
type Entry = { state: 'loading' } | { state: 'ready'; image: IconImage | null }

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
/** Bumped on every settle, so a snapshot read is a stable number rather than a fresh object. */
let revision = 0

function settle(id: string, entry: Entry): void {
  entries.set(id, entry)
  revision += 1
  for (const listener of [...listeners]) listener()
}

/** Null when the gateway has no file to serve; any other refusal throws, so it does not wipe a drawing already held. */
async function fetchIcon(id: string): Promise<IconImage | null> {
  const response = await authFetch(`/api/apps/${encodeURIComponent(id)}/icon.svg`)
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`icon.svg answered ${response.status}`)
  return iconImage(await response.text())
}

async function read(id: string): Promise<void> {
  const image = await fetchIcon(id)
  rememberAppIcon(id, image)
  const held = entries.get(id)
  // The same picture again is left alone, so nothing is redrawn.
  if (held?.state === 'ready' && held.image?.url === image?.url && held.image?.themed === image?.themed) return
  settle(id, { state: 'ready', image })
}

/** Asks for the icon once; a second ask while it is loading or kept does nothing. */
export function ensureAppIcon(id: string): void {
  if (entries.has(id)) return
  const cached = cachedAppIcon(id)
  if (cached) {
    settle(id, { state: 'ready', image: cached })
    void read(id).catch(() => undefined)
    return
  }
  settle(id, { state: 'loading' })
  void read(id).catch(() => settle(id, { state: 'ready', image: null }))
}

/**
 * Reads the icon again, for an app that changed; ask once the list has been read, so that an app just turned off, or
 * whose file is no longer served, is seen to be. The old drawing stays until the new one is there.
 */
export function refreshAppIcon(id: string): void {
  if (!entries.has(id)) return
  const row = appRow(id)
  if (row && !(row.enabled && row.icon.svg)) return forgetAppIcon(id)
  void read(id).catch(() => undefined)
}

/** For a change that names no app: every icon that has been asked for may be the one. */
export function refreshAllAppIcons(): void {
  for (const id of [...entries.keys()]) refreshAppIcon(id)
}

export function forgetAppIcon(id: string): void {
  rememberAppIcon(id, null)
  if (entries.delete(id)) revision += 1
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The app's picture, or null while there is none (loading, absent, or not drawable). */
export function useAppIconImage(id: string, wanted: boolean): IconImage | null {
  useSyncExternalStore(subscribe, () => revision, () => 0)
  const row = useAppRow(id)
  useEffect(() => {
    if (!wanted) return
    // A kept picture waits for the list, which may say the app has been turned off since. A row that says so
    // already means this drawing is about to go.
    if (row ? !(row.enabled && row.icon.svg) : cachedAppIcon(id) !== undefined) return
    ensureAppIcon(id)
  }, [id, wanted, row])
  if (!wanted) return null
  const entry = entries.get(id)
  if (!entry) return cachedAppIcon(id) ?? null
  return entry.state === 'ready' ? entry.image : null
}

/** Test-only. */
export function clearAppIcons(): void {
  entries.clear()
  revision += 1
  for (const listener of [...listeners]) listener()
}

interface GlyphProps { size?: number | string; className?: string; style?: CSSProperties }

/** Sized through a variable, so a caller's `size-*` class wins over it, as it does over a built-in icon's attributes. */
const BOX = 'block shrink-0 w-[var(--app-icon-size)] h-[var(--app-icon-size)] pointer-events-none select-none'

/** A themed picture masks a block of the current colour; any other is an image with its own colours. */
function drawImage(id: string, image: IconImage, { size = 16, className, style, ...rest }: GlyphProps) {
  const shared = { ...rest, className: cn(BOX, className), 'aria-hidden': true, 'data-slot': 'icon', 'data-app-icon': id }
  const sized = { ...style, '--app-icon-size': typeof size === 'number' ? `${size}px` : size }
  if (!image.themed) {
    return createElement('img', { ...shared, src: image.url, alt: '', draggable: false, style: { ...sized, objectFit: 'contain' } })
  }
  const mask = `url("${image.url}") center / contain no-repeat`
  // Kept out of forced-colour mode, which would repaint the background that is the drawing.
  return createElement('span', { ...shared, style: { ...sized, backgroundColor: 'currentColor', forcedColorAdjust: 'none', mask, WebkitMask: mask } })
}

const components = new Map<string, IconComponent>()

/**
 * The icon component for an app: stable for the same app and icon, so a rail row that holds it is not remounted when
 * the list is read again. It takes the props the built-in icons take (`size`, `className`).
 */
export function appIconComponent(row: Pick<AppRow, 'id' | 'icon' | 'enabled'>): IconComponent {
  const wanted = row.enabled && row.icon.svg
  const key = `${row.id}\u0000${wanted ? 'svg' : ''}\u0000${row.icon.name ?? ''}`
  const kept = components.get(key)
  if (kept) return kept
  const fallback: IconComponent = (row.icon.name ? lookupIcon(row.icon.name) : undefined) ?? Puzzle
  const component = function AppIconGlyph(props: GlyphProps) {
    const image = useAppIconImage(row.id, wanted)
    if (image) return drawImage(row.id, image, props)
    return createElement(fallback as ComponentType<GlyphProps>, { ...props, size: props.size ?? 16 })
  } as IconComponent
  components.set(key, component)
  return component
}
