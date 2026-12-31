import { appAdminAction } from "./apps-api.js";
import { matchRoute } from "./route-helpers.js";

/**
 * The gateway-control routes only the operator may drive: a capability-bound
 * session is refused them whatever its rank. Moved out of `api.ts`
 * to pay for that file's size budget, and made a table on the way so it is
 * readable and within the complexity limit; `api.ts` still enforces it. First
 * match wins, in the order the original chain tested them. A route ending in
 * `*` is a prefix.
 */
export const OPERATOR_ONLY_ROUTES: ReadonlyArray<readonly [method: string, route: string, action: string]> = [
  ["PUT", "/api/config", "config update"],
  ["PATCH", "/api/config", "config update"],
  ["POST", "/api/onboarding", "onboarding config update"],
  ["POST", "/api/instances", "workspace creation"],
  ["POST", "/api/instances/:id/start", "workspace start"],
  ["DELETE", "/api/auth/devices/*", "auth device revoke"],
  ["POST", "/api/engines/refresh", "engine registry refresh"],
  ["POST", "/api/engines/held-check/retry", "retry of a failed hold check"],
  ["POST", "/api/engine-limits/refresh", "engine limits refresh"],
  ["POST", "/api/engine-limits/logins/retry", "retry after signing in"],
  ["PUT", "/api/engine-limits/boost", "account boost"],
  ["DELETE", "/api/engine-limits/boost", "account boost"],
  ["PUT", "/api/engine-limits/weekly-reset", "weekly limit reset"],
  ["POST", "/api/engine-limits/dated-resets", "one-off limit reset add"],
  ["PATCH", "/api/engine-limits/dated-resets/:id", "one-off limit reset update"],
  ["DELETE", "/api/engine-limits/dated-resets/:id", "one-off limit reset delete"],
  ["PUT", "/api/engine-limits/dated-resets/auto-use", "one-off limit reset automatic use"],
  ["POST", "/api/board-walk/tick", "board walk manual tick"],
  ["GET", "/api/hooks", "board hooks list"],
  ["GET", "/api/hooks/runs", "board hook run log"],
  ["GET", "/api/hooks/runs/:id", "board hook run detail"],
  ["POST", "/api/hooks/:name/enabled", "board hook enable toggle"],
  ["POST", "/api/connectors/reload", "connector reload"],
  ["POST", "/api/voice/install", "voice speech install"],
  ["GET", "/api/work-grants", "work grants"],
  ["GET", "/api/work-grants/history", "work grant history"],
  ["POST", "/api/work-grants/:host/:id/cancel", "cancelling a work grant"],
  ["POST", "/api/work-grants/hosts/:host/check", "work grant host check"],
  ["DELETE", "/api/sessions/:id", "session delete"],
  ["PUT", "/api/sessions/:id", "session metadata/model update"],
  ["PATCH", "/api/sessions/:id", "session metadata/model update"],
  ["POST", "/api/sessions/:id/duplicate", "session duplicate"],
  ["POST", "/api/sessions/:id/archive", "session archive"],
  ["POST", "/api/sessions/:id/unarchive", "session unarchive"],
  ["POST", "/api/sessions/:id/reset", "session reset"],
  ["POST", "/api/sessions/bulk-delete", "session bulk delete"],
  ["POST", "/api/work-items/archive-done-sessions", "archiving the sessions of done Todos"],
  ["POST", "/api/pins", "chat pin update"],
  ["DELETE", "/api/pins/:key", "chat pin update"],
  ["DELETE", "/api/sessions/:id/queue/:itemId", "session queue item cancel"],
  ["PATCH", "/api/sessions/:id/queue/:itemId", "session queue item edit"],
  ["POST", "/api/sessions/:id/queue/send-now", "session queue send all now"],
  ["POST", "/api/sessions/:id/queue/:itemId/send-now", "session queue item send now"],
  ["DELETE", "/api/sessions/:id/queue", "session queue clear"],
  ["POST", "/api/sessions/:id/queue/pause", "session queue pause"],
  ["POST", "/api/sessions/:id/queue/resume", "session queue resume"],
  ["POST", "/api/cron", "cron create"],
  ["PUT", "/api/cron/:id", "cron update"],
  ["DELETE", "/api/cron/:id", "cron delete"],
  ["POST", "/api/cron/:id/trigger", "cron manual trigger"],
  ["PATCH", "/api/org/employees/:name", "org agent update"],
  ["PATCH", "/api/departments/:slug", "department update"],
  ["POST", "/api/departments/:slug/archive", "department archive"],
  ["POST", "/api/departments/:slug/unarchive", "department unarchive"],
  ["POST", "/api/departments/:slug/projects", "project creation"],
  ["PATCH", "/api/projects/:id", "project update"],
  ["POST", "/api/projects/:id/archive", "project archive"],
  ["POST", "/api/projects/:id/unarchive", "project unarchive"],
  ["GET", "/api/boards/personal", "personal board"],
  ["POST", "/api/boards", "board creation"],
  ["GET", "/api/personal-employees", "personal agents"],
  ["POST", "/api/personal-employees", "personal agent creation"],
  ["PATCH", "/api/personal-employees/:name", "personal agent update"],
  ["DELETE", "/api/personal-employees/:name", "personal agent removal"],
  ["GET", "/api/boards/:department/employees", "board agent grants"],
  ["PUT", "/api/boards/:department/employees/:employee", "board agent grants"],
  ["DELETE", "/api/boards/:department/employees/:employee", "board agent grants"],
  ["DELETE", "/api/skills/:name", "skill removal"],
  ["PUT", "/api/skills/:name", "skill update"],
  ["DELETE", "/api/notices/plugins-removed", "notice dismissal"],
  ["POST", "/api/skills/:name/copy", "skill copy"],
];

function routeMatches(route: string, pathname: string): boolean {
  if (route.endsWith("*")) return pathname.startsWith(route.slice(0, -1));
  return route.includes(":") ? matchRoute(route, pathname) !== null : route === pathname;
}

export function operatorOnlyControlPlaneRoute(method: string, pathname: string): string | null {
  const hit = OPERATOR_ONLY_ROUTES.find(([routeMethod, route]) => routeMethod === method && routeMatches(route, pathname));
  return hit ? hit[2] : appAdminAction(method, pathname);
}
