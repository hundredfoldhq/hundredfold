import { useContext, useEffect } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'
import { rememberApps } from '@/lib/nav-cache'
import { AppsApiError, appsApi } from './api'
import { appDirectory, keepViews, setAppDirectory } from './directory'
import type { AppRow } from './types'

export const APPS_KEY = ['apps'] as const
export const APPS_LIST_KEY = ['apps', 'list'] as const

/* Stands in where the rail or the bar is drawn without an app client (a component on its own): the query is disabled
 * against it, so it never fetches and there are no apps. */
const NO_CLIENT = new QueryClient()

/**
 * The apps the gateway lists, kept as the directory too. Read again on mount, so a rail that mounts after a change
 * made while it was off screen is not stale; `apps:changed` invalidates it (`AppsBridge`).
 */
export function useApps(): { apps: AppRow[] | undefined; isLoading: boolean; error: unknown } {
  const provided = useContext(QueryClientContext)
  const query = useQuery(
    {
      queryKey: APPS_LIST_KEY,
      queryFn: async () => {
        const list = await appsApi.list().catch((error: unknown) => {
          // No apps API at all is an answer, unlike a read that failed: what was kept of the apps goes.
          if (error instanceof AppsApiError && error.status === 404) rememberApps([])
          throw error
        })
        const rows = keepViews(appDirectory(), list)
        setAppDirectory(rows)
        rememberApps(rows)
        return rows
      },
      enabled: provided !== undefined,
      refetchOnMount: true,
      // A gateway without the apps API (or a member's session) has none: not an error worth retrying.
      retry: false,
    },
    provided ?? NO_CLIENT,
  )
  const { data } = query
  useEffect(() => {
    if (data) setAppDirectory(data)
  }, [data])
  return { apps: data, isLoading: query.isLoading, error: query.error }
}
