import { useApps } from "@/apps/use-apps"

/** An app by the name it has now; by its id once it is gone. */
export function AppName({ appId }: { appId: string }) {
  const { apps } = useApps()
  return <>{apps?.find((app) => app.id === appId)?.name ?? appId}</>
}
