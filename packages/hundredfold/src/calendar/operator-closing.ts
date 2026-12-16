import type { Database as DatabaseType } from "better-sqlite3";
import { listAuthSessions, listAuthSessionsForUser } from "../gateway/auth.js";
import { REMOTE_MCP_SESSION_SOURCE } from "../sessions/remote-mcp-session.js";
import { operatorEvents, operatorAccountChoices, type OperatorEvent } from "./operator-account.js";

/**
 * What confirming an account as the operator's closes, and to whom, which the page lists before its button (spec 013, call
 * C79): nothing may be left that the operator finds out about by being shut out. Every entry is read from what exists now,
 * and a thing with no account is named, never counted alone, so that each can be kept: by signing in on it, or by
 * connecting it again with the account's email.
 */

export interface ClosingBoard {
  department: string;
  /** `personal`: a person's own board. `private`: a private board that is not one. */
  kind: "personal" | "private";
  /** Who it closes to: every other owner account, or the operator, when another owner made the board. */
  closesTo: "other-owners" | "operator";
}

export interface ClosingList {
  accountId: string;
  /** The owner accounts that stop reading what is personal to the operator. */
  otherOwners: Array<{ id: string; displayName: string }>;
  boards: ClosingBoard[];
  /** Browsers paired by a code, which have no account: they lose the personal things and keep the company. */
  browsers: Array<{ id: string; name: string; kind: string; lastSeenAt: string }>;
  /** Remote connectors whose email has no account. */
  connectors: Array<{ email: string }>;
  /** Messaging connectors, which go on acting for the operator, and who each answers. */
  messaging: Array<{ id: string; type: string; answers: string }>;
  /** Chats begun from a browser with no account, which from now on act for nobody. */
  chatsActingForNobody: number;
  /** Reset links of this account that end. */
  resetLinks: number;
  /** This account's other browsers, which can be signed out with the confirmation. */
  ownBrowsers: Array<{ id: string; name: string; lastSeenAt: string }>;
  /** What it cannot stop, in the words the page and the documentation use. */
  cannotStop: string;
}

export const CANNOT_STOP =
  "This keeps things private between people who trust each other. An owner runs the company, and so can reach round it: on the gateway's "
  + "machine, in its database or its configuration (who a messaging connector answers to, for one), or by asking an employee that has a "
  + "shell to look there. The terminal, the files the app serves and the logs are not sorted by board. Somebody who sets out to read "
  + "another person's things should be a board member, not an owner.";

const answersOf = (value: unknown): string => {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.length === 0 ? "anyone who writes to it" : list.map(String).join(", ");
};

/** Every messaging connector in the configuration, and who it answers to, since whoever is on it acts for the operator. */
export function messagingConnectors(config: unknown): ClosingList["messaging"] {
  const connectors = (config as { connectors?: Record<string, unknown> } | undefined)?.connectors ?? {};
  return Object.entries(connectors).filter(([type]) => type !== "web").flatMap(([type, value]) => connectorsOf(type, value));
}

type Described = { id?: string; type?: string; allowFrom?: unknown };

function connectorsOf(type: string, value: unknown): ClosingList["messaging"] {
  if (type === "instances" && Array.isArray(value)) {
    return (value as Described[]).map((instance) => ({ id: instance.id ?? "instance", type: instance.type ?? "connector", answers: answersOf(instance.allowFrom) }));
  }
  if (!value || typeof value !== "object") return [];
  const described = value as Described;
  return [{ id: described.id ?? type, type, answers: answersOf(described.allowFrom) }];
}

const isMember = (db: DatabaseType, slot: string): boolean =>
  slot.startsWith("user:") && db.prepare("SELECT 1 FROM users WHERE id = ? AND instance_role = 'member'").get(slot.slice("user:".length)) !== undefined;

/**
 * The boards the confirmation changes who reads. A private board a member made is no owner's now, and stays so. One the
 * person looking at the list made themselves stays theirs when they hand over: it closes to the account being chosen
 * and to nobody else, so it is not "yours" to lose.
 */
function closingBoards(db: DatabaseType, accountId: string, others: Array<{ id: string }>, viewerId: string | undefined): ClosingBoard[] {
  const handingOver = viewerId !== undefined && viewerId !== accountId;
  const rows = db.prepare("SELECT department, personal_owner AS personalOwner, changed_by AS changedBy FROM board_privacy WHERE private = 1 ORDER BY department")
    .all() as Array<{ department: string; personalOwner: string | null; changedBy: string }>;
  return rows.flatMap((board): ClosingBoard[] => {
    if (board.personalOwner === "@operator" || board.personalOwner === `user:${accountId}`) return [{ department: board.department, kind: "personal", closesTo: "other-owners" }];
    if (board.personalOwner !== null || isMember(db, board.changedBy)) return [];
    if (handingOver && board.changedBy === `user:${viewerId}`) return [];
    const byOther = others.some((owner) => board.changedBy === `user:${owner.id}`);
    return [{ department: board.department, kind: "private", closesTo: byOther ? "operator" : "other-owners" }];
  });
}

export function closingList(db: DatabaseType, accountId: string, config: unknown, home: string, viewerId?: string): ClosingList {
  const others = operatorAccountChoices(db).filter((owner) => owner.id !== accountId);
  const boards = closingBoards(db, accountId, others, viewerId);
  const browsers = listAuthSessions(home).filter((device) => device.userId === undefined)
    .map((device) => ({ id: device.id, name: device.name, kind: device.kind, lastSeenAt: device.lastSeenAt }));
  const anchors = db.prepare("SELECT source_ref AS ref FROM sessions WHERE source = ?").all(REMOTE_MCP_SESSION_SOURCE) as Array<{ ref: string }>;
  const emails = [...new Set(anchors.map((anchor) => anchor.ref.slice(REMOTE_MCP_SESSION_SOURCE.length + 1)).filter(Boolean))];
  const connectors = emails.filter((email) => !db.prepare("SELECT 1 FROM users WHERE lower(email) = lower(?)").get(email)).sort().map((email) => ({ email }));
  const chats = db.prepare("SELECT COUNT(*) FROM session_requesters WHERE person = '@operator' AND source IN ('started', 'inherited')").pluck().get() as number;
  const resetLinks = db.prepare("SELECT COUNT(*) FROM user_tokens WHERE purpose = 'reset' AND user_id = ? AND used_at IS NULL AND revoked_at IS NULL").pluck().get(accountId) as number;
  return {
    accountId,
    otherOwners: others,
    boards,
    browsers,
    connectors,
    messaging: messagingConnectors(config),
    chatsActingForNobody: chats,
    resetLinks,
    ownBrowsers: listAuthSessionsForUser(home, accountId).map((device) => ({ id: device.id, name: device.name, lastSeenAt: device.lastSeenAt })),
    cannotStop: CANNOT_STOP,
  };
}

export type { OperatorEvent };
export { operatorEvents };
