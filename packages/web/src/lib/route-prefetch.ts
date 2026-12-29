const routePrefetchers = new Map<string, () => Promise<void>>()

export function registerRoutePrefetch(href: string, prefetch: () => Promise<void>): void {
  routePrefetchers.set(href, prefetch)
}

/** Speculative, so a failure is nobody's: what it would have fetched is asked for again where it is drawn. */
export function prefetchRoute(href: string): void {
  routePrefetchers.get(href)?.().catch(() => {})
}
