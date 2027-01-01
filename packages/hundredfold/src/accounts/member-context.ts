import type { IncomingMessage, ServerResponse } from "node:http";
import type { GoogleAuth } from "../calendar/google/oauth.js";
import type { GoogleSync } from "../calendar/google/sync.js";
import type { CalendarNotices } from "../calendar/notices.js";
import type { CalendarRepair } from "../calendar/repair-service.js";
import type { CalendarRuns } from "../calendar/runs/service.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import type { LiveNotes } from "../notes/human/live-types.js";
import type { HundredfoldConfig } from "../shared/types.js";
import type { MemberStart } from "../gateway/member-start.js";
import type { StopReason, StoppedBy } from "../sessions/held/member-chat-stops.js";
import type { Session } from "../shared/types.js";
import type { ParsedRoute } from "../gateway/route-helpers.js";
import type { AccountsRuntime, MemberPrincipal } from "./runtime.js";
import type { AccountRouteContext } from "./routes-common.js";

/**
 * What a member's own chats are made of on the gateway's side: a start, the words into a chat, and its stop. The member's routes
 * judge which chats are theirs and who may be reached; these run what has been judged (gateway/member-chats.ts).
 */
export interface MemberChatHands {
  start(input: { userId: string; employee: string; prompt: string }): Promise<{ ok: true; session: Session } | { ok: false; status: number; error: string; code?: string }>;
  /** Queues the member's message behind any turn that runs now, and runs it. */
  send(session: Session, message: string): { status: "queued"; messageId: string | undefined; queueItemId: string } | { status: "unavailable" };
  stop(session: Session, by: StoppedBy, reason: StopReason): { wasRunning: boolean; cancelled: number };
}

export interface MemberRouterDeps {
  accounts: AccountsRuntime;
  getConfig: () => Pick<HundredfoldConfig, "gateway"> & Partial<HundredfoldConfig>;
  gatewayAuthToken: string | undefined;
  home: string;
  /** The gateway broadcast: member writes announce themselves on it like any other write, and the operator's browsers hear them. */
  emit?: GatewayEmit;
  /** The gateway's repair service, which keeps each calendar placed. */
  calendarRepair?: () => CalendarRepair;
  /** People's notes that are open. */
  humanNotes?: () => LiveNotes;
  /** The gateway's scheduler runs, and what switches its hourly job on when a calendar is turned on. */
  calendarRuns?: () => CalendarRuns;
  calendarTurnedOn?: () => void;
  /** The gateway's Google connections, and its sync of them: a member connects their own account through them. */
  calendarGoogle?: () => GoogleAuth;
  calendarGoogleSync?: () => GoogleSync;
  /** The gateway's block-start and daily-plan notices, whose next ones a member's phone holds. */
  calendarNotices?: () => CalendarNotices | undefined;
  /** Starts the employee a Todo on a member's personal board is given to (the gateway's own start; the member route judges who may). */
  startTodo?: MemberStart;
  /** The gateway's own start, write and stop of a member's chat (call C95). Absent in a bare context, where no member has a chat route. */
  chats?: MemberChatHands;
}

/** What a member route is given: the request, who is asking, and the path's parameters. */
export interface MemberRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  principal: MemberPrincipal;
  deps: MemberRouterDeps;
  route: ParsedRoute;
  params: Record<string, string>;
}

export interface MemberRoute {
  method: string;
  /** `/api/member/x/:param` style; a literal pattern must precede a parameterised one that would also match. */
  pattern: string;
  run(ctx: MemberRouteContext): void | Promise<void>;
}

/** `AccountRouteContext` for a member: the same helpers the operator's account routes use, with no operator behind them. */
export function accountContext(ctx: MemberRouteContext): AccountRouteContext {
  return {
    req: ctx.req, res: ctx.res, route: ctx.route, rt: ctx.deps.accounts,
    deps: { accounts: ctx.deps.accounts, isOperator: () => false, rejectIdentityGrant: () => false },
  };
}
