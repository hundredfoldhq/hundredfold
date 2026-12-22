import { useApps } from "@/apps/use-apps"

/** The app an actor, author or creator names (`app:<id>`), or null. A board member's reads never carry one. */
export const appIdOf = (actor: string | null | undefined): string | null => (actor?.startsWith("app:") ? actor.slice("app:".length) || null : null)

/** An app by the name it has now; by its id once it is gone. */
export function AppName({ appId }: { appId: string }) {
  const { apps } = useApps()
  return <>{apps?.find((app) => app.id === appId)?.name ?? appId}</>
}

/** How an app is named where a person or an employee would be: "Meal prep (app)". */
export function AppLabel({ appId }: { appId: string }) {
  return <><AppName appId={appId} /> (app)</>
}
