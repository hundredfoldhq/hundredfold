/* The loader of `schedule-surfaces.tsx`, the calendar and picker Schedule message opens. It is its own chunk, fetched once
 * per page: when a draft makes Schedule available and the page is idle, and when the chevron is hovered or focused.
 * A surface is drawn only once the module is in hand (`chat-input` holds the popover shut until then), so what opens is
 * the whole picker at its final size, never an empty shell with the picker arriving after it. */

export type ScheduleSurfacesModule = typeof import('./schedule-surfaces')
let surfaces: ScheduleSurfacesModule | null = null
let loading: Promise<ScheduleSurfacesModule> | null = null

export function preloadScheduleSurfaces(): Promise<ScheduleSurfacesModule> {
  loading ??= import('./schedule-surfaces').then(
    (module) => (surfaces = module),
    (error) => {
      // A failed fetch is forgotten, so the next ask tries again.
      loading = null
      throw error
    },
  )
  return loading
}

/** The module if it has loaded, else null. */
export function loadedScheduleSurfaces(): ScheduleSurfacesModule | null {
  return surfaces
}

/** Starts the fetch from a trigger's pointer, focus or an idle moment; a failure is dropped (the press that asked closes quietly) and the next press asks again. */
export const preloadScheduleSurfacesQuietly = () => { void preloadScheduleSurfaces().catch(() => {}) }
