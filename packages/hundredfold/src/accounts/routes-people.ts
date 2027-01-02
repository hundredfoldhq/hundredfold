import { removalNumbers } from "../notes/human/account-effects.js";
import { clearAuthCookieHeaders, currentAuthDeviceId, listAuthSessionsForUser, revokeAuthSession, revokeAuthSessionsForUser } from "../gateway/auth.js";
import { json, notFound } from "../gateway/route-helpers.js";
import { notifyTodoChanged } from "../work-items/live-events.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { getWorkItem } from "../work-items/store.js";
import { listGrantsForUser } from "./board-members.js";
import { boardsOfRequest } from "./routes-boards.js";
import { managesBoard } from "../calendar/privacy/board-move.js";
import { initialsOf } from "./initials.js";
import {
  INVITE_TTL_MS, OWNER_INVITE_TTL_MS, RESET_TTL_MS, getTokenById, issueToken, listPendingInvites, revokeOpenInvites,
  revokeOpenResets, revokeToken, tokenState,
} from "./tokens.js";
import { requestOrigin } from "./origin.js";
import {
  getUserSession, listUserSessions, revokeUserSession, revokeUserSessionsForUser, notifyUserSessionsRevoked,
} from "./user-sessions.js";
import {
  deleteUser, getUserByEmail, getUserById, listUsers, normalizeDisplayName, normalizeEmail, publicUser, updateUser,
  type UserPatch, type UserRecord,
} from "./users.js";
import { inviteView, readObjectBody, type AccountRouteContext } from "./routes-common.js";
import { protectedAccountRefusal, secondOwnerRefusal, type AccountChange, type GuardRefusal } from "./operator-guard.js";
import { requestPerson } from "./request-account.js";
import { runOperatorRoutes, type OperatorRoute } from "./routes-table.js";
import { deleteAllowance, putAllowance, showAllowance } from "./member-allowance-routes.js";
import { showChats, stopAllChats, stopChat } from "./member-chat-owner-routes.js";

/** The latest time this person was seen on any session: a member session or an operator device their password minted. */
function lastSeenAt(ctx: AccountRouteContext, userId: string): string | null {
  const seen = [
    ...listUserSessions(ctx.rt.getDb(), userId, ctx.rt.now()).map((session) => session.lastSeenAt),
    ...listAuthSessionsForUser(ctx.rt.home, userId).map((device) => device.lastSeenAt),
  ].filter((at): at is string => typeof at === "string" && at.length > 0);
  return seen.length > 0 ? seen.reduce((latest, at) => (at > latest ? at : latest)) : null;
}

function personView(ctx: AccountRouteContext, user: UserRecord, boards = boardsOfRequest(ctx)) {
  return {
    ...publicUser(user),
    initials: initialsOf(user.displayName),
    passwordSet: user.passwordHash !== null,
    lastSeenAt: lastSeenAt(ctx, user.id),
    // A private board the asker is not on is named to them nowhere, whoever else is on it.
    boards: listGrantsForUser(ctx.rt.getDb(), user.id).filter((grant) => boards.canReadBoard(grant.department)).map((grant) => ({ department: grant.department, role: grant.role })),
  };
}

function listPeople(ctx: AccountRouteContext): void {
  const boards = boardsOfRequest(ctx);
  json(ctx.res, { people: listUsers(ctx.rt.getDb()).map((user) => personView(ctx, user, boards)) });
}

/** Everything that lets this user act: member sessions and the operator devices their password minted. */
function revokeEverything(ctx: AccountRouteContext, userId: string): number {
  const members = revokeUserSessionsForUser(ctx.rt.getDb(), userId, { now: ctx.rt.now() });
  return members + revokeAuthSessionsForUser(ctx.rt.home, userId);
}

function parsePatch(body: Record<string, unknown>): UserPatch | string {
  const patch: UserPatch = {};
  if (body.displayName !== undefined) {
    const name = normalizeDisplayName(body.displayName);
    if (!name) return "Display name must be 1 to 80 characters";
    patch.displayName = name;
  }
  if (body.status !== undefined) {
    if (body.status !== "active" && body.status !== "disabled") return "status must be active or disabled";
    patch.status = body.status;
  }
  if (body.instanceRole !== undefined) {
    if (body.instanceRole !== "member" && body.instanceRole !== "owner") return "instanceRole must be member or owner";
    patch.instanceRole = body.instanceRole;
  }
  return Object.keys(patch).length > 0 ? patch : "Nothing to change: send displayName, status or instanceRole";
}

/**
 * What follows a change of status or role. Disabling ends every session; demoting an owner ends the operator devices
 * their password minted, and promoting a member ends their member sessions so the next sign-in is the operator one.
 */
function settleAccess(ctx: AccountRouteContext, before: UserRecord, after: UserRecord): void {
  const { id } = after;
  if (after.status !== before.status && after.status === "disabled") {
    revokeEverything(ctx, id);
    ctx.deps.endMemberChats?.(memberIdentity(id), "disabled");
  } else if (after.instanceRole !== before.instanceRole) {
    if (after.instanceRole === "member") revokeAuthSessionsForUser(ctx.rt.home, id);
    else revokeUserSessionsForUser(ctx.rt.getDb(), id, { now: ctx.rt.now() });
    // What they had running as the one they were stops: an owner made a member, a member made an owner (call C97).
    ctx.deps.endMemberChats?.(memberIdentity(id), "role-changed");
  }
  if (after.status !== before.status && after.status === "active") ctx.deps.resumeCalendar?.(memberIdentity(id));
}

/** Writes the refusal and returns true when this request may not touch that account like that. */
function refusedForOperatorAccount(ctx: AccountRouteContext, targetId: string, change: AccountChange): boolean {
  const refusal = protectedAccountRefusal(ctx.rt.getDb(), requestPerson(ctx.req, ctx.rt.home, ctx.rt, ctx.deps.gatewayToken?.()), targetId, change);
  return refusal ? answerGuard(ctx, refusal) : false;
}

function answerGuard(ctx: AccountRouteContext, refusal: GuardRefusal): true {
  json(ctx.res, { error: refusal.error, code: refusal.code }, refusal.status);
  return true;
}

const activeOwner = (user: Pick<UserRecord, "status" | "instanceRole">): boolean => user.status === "active" && user.instanceRole === "owner";

/** What a patch would do to the operator's account: demote it, promote it back, disable it or switch it on. */
function patchHarm(before: UserRecord, patch: UserPatch): AccountChange | undefined {
  if (patch.instanceRole !== undefined && patch.instanceRole !== before.instanceRole) return patch.instanceRole === "member" ? "demote" : "promote";
  if (patch.status !== undefined && patch.status !== before.status) return patch.status === "disabled" ? "disable" : "enable";
  return undefined;
}

/** The guard a patch has to pass: what it would do to the operator's account, and whether it makes another owner. */
function patchRefusal(ctx: AccountRouteContext, before: UserRecord, patch: UserPatch): boolean {
  const harm = patchHarm(before, patch);
  if (harm && refusedForOperatorAccount(ctx, before.id, harm)) return true;
  const after = { status: patch.status ?? before.status, instanceRole: patch.instanceRole ?? before.instanceRole };
  const refusal = activeOwner(after) && !activeOwner(before) ? secondOwnerRefusal(ctx.rt.getDb()) : undefined;
  return refusal ? answerGuard(ctx, refusal) : false;
}

/** Writes the refusal and returns true when an invite for this role would make a second owner before the first has decided. */
function refusedSecondOwner(ctx: AccountRouteContext, instanceRole: unknown): boolean {
  const blocked = instanceRole === "owner" ? secondOwnerRefusal(ctx.rt.getDb()) : undefined;
  return blocked ? answerGuard(ctx, blocked) : false;
}

async function patchPerson(ctx: AccountRouteContext, id: string): Promise<void> {
  const body = await readObjectBody(ctx);
  if (!body) return;
  const existing = getUserById(ctx.rt.getDb(), id);
  if (!existing) return notFound(ctx.res);
  const patch = parsePatch(body);
  if (typeof patch === "string") return json(ctx.res, { error: patch }, 400);
  if (patchRefusal(ctx, existing, patch)) return;
  const updated = updateUser(ctx.rt.getDb(), id, patch, ctx.rt.now())!;
  settleAccess(ctx, existing, updated);
  json(ctx.res, { person: personView(ctx, updated) });
}

/** What whoever is about to remove an account is told of its notes: numbers, and nothing of any note. */
function showRemoval(ctx: AccountRouteContext, id: string): void {
  if (refusedForOperatorAccount(ctx, id, "delete")) return;
  json(ctx.res, { notes: removalNumbers(ctx.rt.getDb(), id) });
}

/**
 * True, once it is answered, where the removal would delete more notes than whoever asks for it was told: `deletingNotes`
 * is that number. A request without it is not asked about notes. Nothing may be awaited between this and the removal.
 */
function refusedForMoreNotes(ctx: AccountRouteContext, id: string): boolean {
  const told = new URL(ctx.req.url ?? "/", "http://localhost").searchParams.get("deletingNotes");
  if (told === null) return false;
  if (!/^\d+$/.test(told)) {
    json(ctx.res, { error: "deletingNotes is a number of notes" }, 400);
    return true;
  }
  if (removalNumbers(ctx.rt.getDb(), id).deleted <= Number(told)) return false;
  json(ctx.res, { error: "This has changed since you opened it.", code: "notes_changed" }, 409);
  return true;
}

function removePerson(ctx: AccountRouteContext, id: string): void {
  if (!getUserById(ctx.rt.getDb(), id)) return notFound(ctx.res);
  if (refusedForOperatorAccount(ctx, id, "delete")) return;
  // Before anything is done: signing them out and removing their agents cannot be taken back.
  if (refusedForMoreNotes(ctx, id)) return;
  revokeAuthSessionsForUser(ctx.rt.home, id);
  // What runs of theirs stops, and their employees go; their chats stay stored, and nobody can open them (call C97).
  ctx.deps.endMemberChats?.(memberIdentity(id), "removed");
  // Each Todo that named them as the person changed: its card refreshes live, as for any person change.
  deleteUser(ctx.rt.getDb(), id, (todoIds) => {
    for (const todoId of todoIds) {
      const item = getWorkItem(todoId);
      if (item) notifyTodoChanged(item, "metadata-updated");
    }
  });
  // Their Google tokens, synced events and sync stop with the account.
  ctx.deps.forgetCalendar?.(memberIdentity(id));
  notifyUserSessionsRevoked();
  json(ctx.res, { status: "ok" });
}

function issueResetLink(ctx: AccountRouteContext, id: string): void {
  const db = ctx.rt.getDb();
  const user = getUserById(db, id);
  if (!user) return notFound(ctx.res);
  if (refusedForOperatorAccount(ctx, id, "reset-link")) return;
  revokeOpenResets(db, user.id, ctx.rt.now());
  const { token, record } = issueToken(db, {
    purpose: "reset", email: user.email, userId: user.id, createdBy: "operator", ttlMs: RESET_TTL_MS, now: ctx.rt.now(),
  });
  const origin = requestOrigin(ctx.req);
  json(ctx.res, { link: origin ? `${origin}/reset#${token}` : null, expiresAt: record.expiresAt });
}

/** A person's sessions; `current` is true for the one this request rides on (an operator device), never for a member session: an operator request does not ride on one. */
function sessionViews(ctx: AccountRouteContext, userId: string): unknown[] {
  const currentDevice = currentAuthDeviceId(ctx.req.headers, ctx.rt.home);
  const members = listUserSessions(ctx.rt.getDb(), userId, ctx.rt.now()).map((session) => ({
    id: session.id, kind: "member", createdAt: session.createdAt, lastSeenAt: session.lastSeenAt, expiresAt: session.expiresAt,
    userAgent: session.userAgent, ip: session.ip, current: false,
  }));
  const devices = listAuthSessionsForUser(ctx.rt.home, userId).map((device) => ({
    id: device.id, kind: "device", name: device.name, createdAt: device.createdAt, lastSeenAt: device.lastSeenAt,
    userAgent: device.userAgent ?? null, ip: device.lastIp ?? null, current: device.id === currentDevice,
  }));
  return [...members, ...devices];
}

function revokeOneSession(ctx: AccountRouteContext, userId: string, sessionId: string): void {
  const db = ctx.rt.getDb();
  if (sessionId.startsWith("uss_")) {
    const session = getUserSession(db, sessionId);
    if (!session || session.userId !== userId || !revokeUserSession(db, sessionId, ctx.rt.now())) return notFound(ctx.res);
    return json(ctx.res, { status: "ok" });
  }
  const device = listAuthSessionsForUser(ctx.rt.home, userId).find((candidate) => candidate.id === sessionId);
  if (!device || !revokeAuthSession(ctx.rt.home, sessionId)) return notFound(ctx.res);
  const current = currentAuthDeviceId(ctx.req.headers, ctx.rt.home) === sessionId;
  if (current) ctx.res.setHeader("Set-Cookie", clearAuthCookieHeaders(ctx.rt.home));
  json(ctx.res, { status: "ok", current });
}

async function createInstanceInvite(ctx: AccountRouteContext): Promise<void> {
  const body = await readObjectBody(ctx);
  if (!body) return;
  const email = normalizeEmail(body.email);
  if (!email) return json(ctx.res, { error: "A valid email address is required" }, 400);
  const instanceRole = body.instanceRole ?? "member";
  if (instanceRole !== "member" && instanceRole !== "owner") return json(ctx.res, { error: "instanceRole must be member or owner" }, 400);
  const db = ctx.rt.getDb();
  if (getUserByEmail(db, email)) {
    return json(ctx.res, { error: "That email already has an account. Change its instance role instead." }, 409);
  }
  if (refusedSecondOwner(ctx, instanceRole)) return;
  revokeOpenInvites(db, email, null, ctx.rt.now());
  const { token, record } = issueToken(db, {
    purpose: "invite", email, instanceRole, createdBy: "operator", now: ctx.rt.now(),
    ttlMs: instanceRole === "owner" ? OWNER_INVITE_TTL_MS : INVITE_TTL_MS,
  });
  const origin = requestOrigin(ctx.req);
  json(ctx.res, { invite: inviteView(record), link: origin ? `${origin}/invite#${token}` : null, expiresAt: record.expiresAt });
}

/** An invite to a private board the asker is not on is closed to them here too (C33). */
const hiddenInvite = (ctx: AccountRouteContext, invite: { department: string | null }): boolean =>
  !boardsOfRequest(ctx).canReadBoard(invite.department);

/** Taking an invite back changes who is on its board, which on a private one is its owner's alone. */
const managesInvite = (ctx: AccountRouteContext, invite: { department: string | null }): boolean =>
  invite.department === null || managesBoard(ctx.rt.getDb(), boardsOfRequest(ctx).reader, invite.department);

function listInvites(ctx: AccountRouteContext): void {
  const open = listPendingInvites(ctx.rt.getDb(), { now: ctx.rt.now() }).filter((invite) => !hiddenInvite(ctx, invite));
  json(ctx.res, { invites: open.map(inviteView) });
}

function revokeInvite(ctx: AccountRouteContext, id: string): void {
  const db = ctx.rt.getDb();
  const record = getTokenById(db, id);
  if (!record || record.purpose !== "invite" || hiddenInvite(ctx, record) || !managesInvite(ctx, record) || tokenState(record, ctx.rt.now()) !== "valid" || !revokeToken(db, id, ctx.rt.now())) {
    return notFound(ctx.res);
  }
  json(ctx.res, { status: "ok" });
}

const idOf = (params: Record<string, string>): string => params.id!;

function showPerson(ctx: AccountRouteContext, params: Record<string, string>): void {
  const user = getUserById(ctx.rt.getDb(), idOf(params));
  if (user) json(ctx.res, { person: personView(ctx, user) });
  else notFound(ctx.res);
}

/** A route that names a person: 404 for one who does not exist, before anything else. */
const forPerson = (run: (ctx: AccountRouteContext, params: Record<string, string>) => void | Promise<void>): OperatorRoute["run"] =>
  (ctx, params) => (getUserById(ctx.rt.getDb(), idOf(params)) ? run(ctx, params) : notFound(ctx.res));

// Literal paths first: `/api/people/invites` must not be read as a person called "invites".
const ROUTES: readonly OperatorRoute[] = [
  { method: "GET", pattern: "/api/people", run: listPeople },
  { method: "GET", pattern: "/api/people/invites", run: listInvites },
  { method: "POST", pattern: "/api/people/invites", run: createInstanceInvite },
  { method: "DELETE", pattern: "/api/people/invites/:id", run: (ctx, params) => revokeInvite(ctx, idOf(params)) },
  { method: "GET", pattern: "/api/people/:id", run: showPerson },
  { method: "PATCH", pattern: "/api/people/:id", run: (ctx, params) => patchPerson(ctx, idOf(params)) },
  { method: "DELETE", pattern: "/api/people/:id", run: (ctx, params) => removePerson(ctx, idOf(params)) },
  { method: "GET", pattern: "/api/people/:id/removal", run: forPerson((ctx, params) => showRemoval(ctx, idOf(params))) },
  { method: "POST", pattern: "/api/people/:id/reset-link", run: (ctx, params) => issueResetLink(ctx, idOf(params)) },
  { method: "GET", pattern: "/api/people/:id/sessions", run: forPerson((ctx, params) => json(ctx.res, { sessions: sessionViews(ctx, idOf(params)) })) },
  { method: "DELETE", pattern: "/api/people/:id/sessions", run: forPerson((ctx, params) => json(ctx.res, { status: "ok", revoked: revokeEverything(ctx, idOf(params)) })) },
  { method: "GET", pattern: "/api/people/:id/employee-allowance", run: forPerson(showAllowance) },
  { method: "PUT", pattern: "/api/people/:id/employee-allowance", run: forPerson(putAllowance) },
  { method: "DELETE", pattern: "/api/people/:id/employee-allowance", run: forPerson(deleteAllowance) },
  { method: "GET", pattern: "/api/people/:id/employee-chats", run: forPerson(showChats) },
  { method: "POST", pattern: "/api/people/:id/employee-chats/stop", run: forPerson(stopAllChats) },
  { method: "POST", pattern: "/api/people/:id/employee-chats/:chat/stop", run: forPerson(stopChat) },
  { method: "DELETE", pattern: "/api/people/:id/sessions/:sid", run: forPerson((ctx, params) => revokeOneSession(ctx, idOf(params), params.sid!)) },
];

/** `/api/people*`, operator only. True when the request was answered. */
export function handlePeopleRoute(ctx: AccountRouteContext): Promise<boolean> {
  return runOperatorRoutes(ROUTES, ctx);
}
