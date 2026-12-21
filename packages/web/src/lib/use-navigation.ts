import { useContext } from "react"
import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query"
import { AREAS } from "@/contrib/types"
import { useContributions } from "@/contrib/use-contributions"
import { appNavItems } from "@/apps/nav-items"
import { useApps } from "@/apps/use-apps"
import { api } from "./api"
import { navigationFor, type Navigation } from "./nav"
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
      queryFn: async () => navigationOrderOf((await api.getConfig()).config.navigation),
      enabled: provided !== undefined,
      // The rail or the bar may mount after a change invalidated this while neither was on screen.
      refetchOnMount: true,
    },
    provided ?? NO_CLIENT,
  )
  return data
}

/**
 * `navigationFor`, in the operator's order, with the apps the gateway lists, and subscribed to the `sidebar.nav` area.
 *
 * The subscription is the whole point and the returned snapshot is unused:
 * `navigationFor` reads the registry itself, so without a subscription a plugin
 * enabled after the rail mounted would sit in the registry unrendered until
 * something unrelated re-rendered it.
 */
export function useNavigation(notesEnabled: boolean, calendarEnabled = false): Navigation {
  useContributions(AREAS.sidebarNav)
  const { apps } = useApps()
  return navigationFor(notesEnabled, calendarEnabled, useNavigationOrder(), appNavItems(apps))
}
