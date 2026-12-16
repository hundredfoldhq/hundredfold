import { GOOD_PASSWORD } from "./accounts-harness.js";
import { startBoardHarness, type BoardHarness, type BoardReply } from "./board-harness.js";

/**
 * A gateway with two owner accounts who are different people, and what the one-operator tests (calls C78 and C79) need
 * around them: a way to make an owner, to sign in as one, to confirm, and to put the gateway's database back as it was
 * found. Everything goes through the real request handler, so a route that forgets to ask is found.
 */

export interface Owner { id: string; email: string; cookie: string; slot: string }

const cookieOf = (reply: BoardReply): string => reply.cookies.map((c) => c.split(";")[0]).join("; ");

export async function startWorld(): Promise<BoardHarness> {
  return startBoardHarness({ sessions: true, calendar: { enabled: true, timeZone: "Europe/London" } });
}

/** An owner account made the way the app makes one: an invite from the gateway's token, accepted in a browser. */
export async function makeOwner(h: BoardHarness, email: string): Promise<Owner> {
  const invite = await h.operator("POST", "/api/people/invites", { email, instanceRole: "owner" });
  if (invite.status !== 200) throw new Error(`owner invite refused: ${invite.status} ${invite.text}`);
  const accept = await h.request("POST", "/api/auth/invites/accept", { body: { token: invite.body.link.split("#")[1], displayName: email.split("@")[0], password: GOOD_PASSWORD } });
  if (accept.status !== 200) throw new Error(`owner accept refused: ${accept.status} ${accept.text}`);
  const id = (h.db.prepare("SELECT id FROM users WHERE email = ?").get(email.toLowerCase()) as { id: string }).id;
  return { id, email, cookie: cookieOf(accept), slot: `user:${id}` };
}

/** Another browser of the same owner. */
export async function signIn(h: BoardHarness, owner: Pick<Owner, "email">): Promise<string> {
  const login = await h.request("POST", "/api/auth/login", { body: { email: owner.email, password: GOOD_PASSWORD } });
  if (login.status !== 200) throw new Error(`sign-in refused: ${login.status} ${login.text}`);
  return cookieOf(login);
}

export const asOwner = (h: BoardHarness, owner: Pick<Owner, "cookie">, method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<BoardReply> =>
  h.request(method, url, { cookie: owner.cookie, ...(body === undefined ? {} : { body }), ...(headers ? { headers } : {}) });

/** A paired browser: it holds a device that verifies, and no account. */
export async function pairBrowser(h: BoardHarness, name = "Paired browser"): Promise<string> {
  const { createAuthSession } = await import("../../gateway/auth.js");
  const { authCookieHeaders } = await import("../../gateway/auth-cookies.js");
  const { secret, device } = createAuthSession(h.home, { headers: {}, socket: { remoteAddress: "203.0.113.9" } } as never, { name, kind: "remote" });
  return authCookieHeaders(secret, device.id, h.home).map((header) => header.split(";")[0]).join("; ");
}

/** The operator confirms their own account, as the page's button does. */
export async function confirm(h: BoardHarness, owner: Owner, extra: Record<string, unknown> = {}): Promise<BoardReply> {
  return asOwner(h, owner, "PATCH", "/api/calendar/operator-account", { accountId: owner.id, confirm: true, ...extra });
}

/** Unconfirmed, unset and nothing else: the instance as it was before this existed, with whoever is left. */
export function forgetChoice(h: BoardHarness): void {
  h.db.prepare("DELETE FROM calendar_operator_account").run();
  h.db.prepare("DELETE FROM calendar_operator_events").run();
}

/** What the one-operator tests read and write at: both owners' personal boards and Todos, the operator's calendar and chats. */
export interface Seeded {
  op: Owner;
  other: Owner;
  opBoard: string;
  otherBoard: string;
  opTodo: string;
  otherTodo: string;
  sharedTodo: string;
  /** A chat of an ordinary employee that read the operator's personal board. */
  opChat: string;
  /** A chat that read the other owner's. */
  otherChat: string;
  /** A chat that read nothing private. */
  openChat: string;
  /** A scheduler run on the operator's calendar. */
  opRun: string;
}

export const SECRET = "Heron-merger-plan";
export const OTHER_SECRET = "Otter-surgery-plan";

const todoOn = async (h: BoardHarness, who: Owner, department: string, title: string): Promise<string> => {
  const made = await asOwner(h, who, "POST", "/api/work-items", { title, department });
  if (made.status !== 201) throw new Error(`Todo not made: ${made.status} ${made.text}`);
  return made.body.workItem.id as string;
};

/** Two owners, the first confirmed, and something personal to each: a Todo on their own board, a chat that read it, and a run. */
export async function seedWorld(h: BoardHarness): Promise<Seeded> {
  const op = await makeOwner(h, "olive@example.test");
  const confirmed = await confirm(h, op);
  if (confirmed.status !== 200) throw new Error(`not confirmed: ${confirmed.status} ${confirmed.text}`);
  const other = await makeOwner(h, "sam@example.test");
  const opBoard = (await asOwner(h, op, "GET", "/api/boards/personal")).body.department as string;
  const otherBoard = (await asOwner(h, other, "GET", "/api/boards/personal")).body.department as string;
  const opTodo = await todoOn(h, op, opBoard, SECRET);
  const otherTodo = await todoOn(h, other, otherBoard, OTHER_SECRET);
  const sharedTodo = await todoOn(h, op, "ops", "Shared roadmap");
  const { createSession } = await import("../../sessions/registry.js");
  const { recordMarks } = await import("../../calendar/privacy/marks.js");
  const chat = (): string => createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;
  const [opChat, otherChat, openChat, opRun] = [chat(), chat(), chat(), chat()];
  recordMarks(h.db, opChat, [opBoard]);
  recordMarks(h.db, otherChat, [otherBoard]);
  h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES ('run_op', '@operator', 'manual', 'running', 'f', ?, ?)")
    .run(new Date().toISOString(), opRun);
  return { op, other, opBoard, otherBoard, opTodo, otherTodo, sharedTodo, opChat, otherChat, openChat, opRun };
}
