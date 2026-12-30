/**
 * Where the page starts again after a link that needs another paired gateway
 * (specs/023-app-links/design.md). Kept apart from the link handling so the
 * gateway bootstrap can read it without importing what imports the bootstrap.
 */

export interface LinkTarget {
  profileId: string
  path: string
}

let target: LinkTarget | undefined
let restarting = false

export function rememberLinkTarget(next: LinkTarget): void {
  target = next
}

export function forgetLinkTarget(): void {
  target = undefined
}

/**
 * Called as the page is about to start again on `activeId`: the path it starts on, if a link asked for one on that
 * gateway. A link taken from the shell after this would be lost with the page, so none is (see `pageIsRestarting`).
 */
export function beginRestart(activeId: string | undefined): string | undefined {
  restarting = true
  return target && target.profileId === activeId ? target.path : undefined
}

export function pageIsRestarting(): boolean {
  return restarting
}

/** Test-only: a page that has not started to leave and holds no target. */
export function resetLinkTarget(): void {
  target = undefined
  restarting = false
}
