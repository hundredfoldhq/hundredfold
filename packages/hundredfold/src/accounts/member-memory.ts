/**
 * A board member's Memory page: the memory routes that are a person's, under `/api/member/memory/`, answered by the same
 * handlers for the member as themselves. What they may read and do is their grant on each store (memory/access.ts), and
 * what an entry's Todo, session and project show them is what their own routes would (memory/provenance.ts).
 */
import { notFound } from "../gateway/route-helpers.js";
import { MEMORY_ROUTES, serveMemoryRoute, type MemoryRoute } from "../memory/routes.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import type { MemberRoute, MemberRouteContext } from "./member-context.js";
import { getUserSession, sessionLive } from "./user-sessions.js";
import { getUserById } from "./users.js";

/** Whether the sign-in that carried this request is still good: a body can outlast it. */
function stillSignedIn({ principal, deps }: MemberRouteContext): boolean {
  const db = deps.accounts.getDb();
  const session = getUserSession(db, principal.sessionId);
  return !!session && sessionLive(session, Date.now()) && getUserById(db, principal.userId)?.status === "active";
}

async function serve(ctx: MemberRouteContext, route: MemoryRoute): Promise<void> {
  const getConfig = () => ctx.deps.getConfig() as HundredfoldConfig;
  if (!memoryOn(getConfig())) return notFound(ctx.res);
  const identify = () => (stillSignedIn(ctx) ? { kind: "person" as const, userId: ctx.principal.userId } : null);
  await serveMemoryRoute({
    req: ctx.req, res: ctx.res, getConfig, identify, id: ctx.params.id ?? "", query: ctx.route.url.searchParams,
  }, route);
}

/** A function, not a list: the two route modules load each other's imports. */
export function memberMemoryRoutes(): MemberRoute[] {
  return MEMORY_ROUTES.filter((route) => route.member).map((route) => ({
    method: route.method,
    pattern: route.pattern.replace("/api/memory/", "/api/member/memory/"),
    run: (ctx) => serve(ctx, route),
  }));
}
