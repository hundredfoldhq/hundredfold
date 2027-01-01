import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { appNavItems } from "@/apps/nav-items"
import { useApps } from "@/apps/use-apps"
import { api } from "./api"
import { navCache, rememberNavigationOrder } from "./nav-cache"
import { navigationFor, type Navigation, type SwitchedPages } from "./nav"
import { navigationOrderOf, type NavigationOrder } from "./nav-order"
import { queryKeys } from "./query-keys"

/* Stands in for the app's client where the rail or the bar is drawn without one (a component rendered on its own):
 * the query is disabled against it, so it never fetches and the order is the default. */
const NO_CLIENT = new QueryClient()

/** The operator's `navigation:` lists. Under the config key, so a saved or hand-edited config.yaml is read again. */
function useNavigationOrder(): NavigationOrder | undefined {
  const provided = useContext(QueryClientContext)
  const { data } = useQuery(
    {
      queryKey: [...queryKeys.config, "navigation"],
      queryFn: async () => {
        const order = navigationOrderOf((await api.getConfig()).config.navigation)
        rememberNavigationOrder(order)
        return order
      },
      enabled: provided !== undefined,
      // The rail or the bar may mount after a change invalidated this while neither was on screen.
      refetchOnMount: true,
    },
    provided ?? NO_CLIENT,
  )
  return data
}

/** `navigationFor`, in the operator's order, with the apps the gateway lists. Each is what it last was until the
 *  gateway has answered (nav-cache.ts). */
export function useNavigation(notesEnabled: boolean, calendarEnabled = false, pages: SwitchedPages = {}): Navigation {
  const { apps } = useApps()
  const order = useNavigationOrder()
  const cached = navCache()
  return navigationFor(notesEnabled, calendarEnabled, order ?? cached.order, appNavItems(apps ?? cached.apps), pages)
}
