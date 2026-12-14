import { useCallback, useContext } from "react"
import { UNSAFE_NavigationContext, type To } from "react-router-dom"

/**
 * `navigate`, or null outside a router. A link rendered where no router exists (a transcript preview, a test
 * harness) keeps its own href rather than throwing, so the components that open things in-app can sit anywhere.
 * `replace` and `state` are what the history entry takes.
 */
export type OptionalNavigate = (to: To, options?: { replace?: boolean; state?: unknown }) => void

export function useOptionalNavigate(): OptionalNavigate | null {
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator
  const go = useCallback<OptionalNavigate>((to, options) => {
    if (!navigator) return
    if (options?.replace) navigator.replace(to, options.state)
    else navigator.push(to, options?.state)
  }, [navigator])
  return navigator ? go : null
}
