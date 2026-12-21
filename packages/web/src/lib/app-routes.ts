import { matchPath } from "react-router-dom"

export type AppRouteAvailability = "always" | "notes-enabled" | "calendar-enabled"

export interface AppRouteDescriptor {
  id: string
  path: string
  availability: AppRouteAvailability
  /** The semantic surface an operator names. Redirects name their destination. */
  surface: string
}

/**
 * The paths the shipped router can render. Route elements stay in `main.tsx`;
 * the ids and paths live here.
 */
export const APP_ROUTES = [
  { id: "chat", path: "/", availability: "always", surface: "chat" },
  { id: "chat-redirect", path: "/chat/:sessionId?", availability: "always", surface: "chat" },
  { id: "cron-list", path: "/cron", availability: "always", surface: "cron" },
  { id: "cron-detail", path: "/cron/:id", availability: "always", surface: "cron" },
  { id: "todos-index", path: "/todos", availability: "always", surface: "todos" },
  { id: "todo-board", path: "/todos/b/:board", availability: "always", surface: "todos" },
  { id: "todo-detail", path: "/todos/:todoId", availability: "always", surface: "todo" },
  { id: "calendar", path: "/calendar", availability: "calendar-enabled", surface: "calendar" },
  { id: "notes-list", path: "/notes", availability: "notes-enabled", surface: "notes" },
  { id: "notes", path: "/notes/*", availability: "notes-enabled", surface: "notes" },
  { id: "kanban-redirect", path: "/kanban", availability: "always", surface: "todos" },
  { id: "logs", path: "/logs", availability: "always", surface: "logs" },
  { id: "limits", path: "/limits", availability: "always", surface: "limits" },
  { id: "statistics", path: "/statistics", availability: "always", surface: "statistics" },
  { id: "auto-dispatch", path: "/auto-dispatch", availability: "always", surface: "auto-dispatch" },
  { id: "hooks", path: "/hooks", availability: "always", surface: "hooks" },
  { id: "org", path: "/org", availability: "always", surface: "org" },
  { id: "settings-plugins", path: "/settings/plugins", availability: "always", surface: "settings-plugins" },
  { id: "settings", path: "/settings", availability: "always", surface: "settings" },
  { id: "settings-section", path: "/settings/:section", availability: "always", surface: "settings" },
  { id: "skills-list", path: "/skills", availability: "always", surface: "skills" },
  { id: "skill-detail", path: "/skills/:name", availability: "always", surface: "skill" },
  { id: "apps", path: "/apps/*", availability: "always", surface: "app" },
  { id: "file", path: "/file", availability: "always", surface: "file" },
  { id: "view", path: "/view", availability: "always", surface: "view" },
  { id: "more", path: "/more", availability: "always", surface: "more" },
  { id: "plugin-contributed", path: "/*", availability: "always", surface: "plugin" },
] as const satisfies readonly AppRouteDescriptor[]

export type AppRouteId = (typeof APP_ROUTES)[number]["id"]

/** First concrete match wins; the plugin splat is intentionally last. */
export function matchAppRoute(pathname: string): (typeof APP_ROUTES)[number] | undefined {
  return APP_ROUTES.find((route) => matchPath({ path: route.path, end: true }, pathname) !== null)
}
