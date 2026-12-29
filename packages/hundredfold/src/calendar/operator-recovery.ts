import type { Database as DatabaseType } from "better-sqlite3";
import { issueToken, RESET_TTL_MS, revokeOpenResets } from "../accounts/tokens.js";
import { getUserByEmail, getUserById, normalizeEmail, updateUser } from "../accounts/users.js";
import { operatorMode } from "./operator-mode.js";
import {
  operatorAccountChoices, operatorEvents, readOperatorChoice, setOperatorAccount, type OperatorChoice, type OperatorEvent,
} from "./operator-account.js";

/**
 * What `hundredfold operator-account` does on the gateway's machine, with the database in hand and the app closed or not
 * (spec 013, call C79). Whoever is on the machine can read the database anyway, so this is the way back in for the operator,
 * and never one for an agent: the command refuses inside an agent's session, and so does the pair of checks here.
 */

export class OperatorCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperatorCommandError";
  }
}

/** The environment of an agent's session, which holds its id: a command that decides who the operator is refuses there. */
export function insideAgentSession(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.HUNDREDFOLD_SESSION_ID || env.HUNDREDFOLD_SESSION_CAPABILITY);
}

export interface OperatorAccountReport {
  choice: OperatorChoice["state"];
  account: { id: string; email: string; displayName: string; status: string; role: string } | null;
  chosenBy: string | null;
  chosenAt: string | null;
  confirmedAt: string | null;
  closed: boolean;
  /** An owner account that could be chosen. */
  owners: Array<{ id: string; email: string; displayName: string }>;
  events: OperatorEvent[];
}

export function reportOperatorAccount(db: DatabaseType): OperatorAccountReport {
  const choice = readOperatorChoice(db);
  const row = db.prepare("SELECT user_id AS userId, chosen_by AS chosenBy, chosen_at AS chosenAt, confirmed_at AS confirmedAt FROM calendar_operator_account WHERE id = 1")
    .get() as { userId: string | null; chosenBy: string; chosenAt: string; confirmedAt: string | null } | undefined;
  const user = row?.userId ? getUserById(db, row.userId) : undefined;
  const owners = operatorAccountChoices(db).map(({ id, displayName }) => ({ id, displayName, email: getUserById(db, id)?.email ?? "" }));
  return {
    choice: choice.state,
    account: user ? { id: user.id, email: user.email, displayName: user.displayName, status: user.status, role: user.instanceRole } : null,
    chosenBy: row?.chosenBy ?? null,
    chosenAt: row?.chosenAt ?? null,
    confirmedAt: row?.userId ? row.confirmedAt : null,
    closed: operatorMode(db).closed,
    owners,
    events: operatorEvents(db, 10),
  };
}

function ownerByEmail(db: DatabaseType, rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  const user = email ? getUserByEmail(db, email) : undefined;
  if (!user) throw new OperatorCommandError(`There is no account with the email ${rawEmail}`);
  return user;
}

export interface SetOptions {
  /** Sign-in is on, so the choice can be confirmed. Where it is off, it is chosen and nothing closes. */
  authRequired: boolean;
  at?: string;
}

/** `set <email>`: the account becomes the operator's, confirmed where sign-in is on. Whoever is on the machine decides. */
export function setOperatorByToken(db: DatabaseType, email: string, options: SetOptions): { confirmed: boolean; accountId: string } {
  const user = ownerByEmail(db, email);
  if (user.status !== "active" || user.instanceRole !== "owner") {
    throw new OperatorCommandError(`${user.email} is not an active owner account. \`recover ${user.email}\` makes it one`);
  }
  const confirm = options.authRequired;
  setOperatorAccount(db, user.id, "gateway-token", options.at, { confirm, kind: confirm ? "confirmed" : "chosen" });
  return { confirmed: confirm, accountId: user.id };
}

/** `unset`: nobody is the operator's account, and every owner account reads everything again. */
export function unsetOperatorByToken(db: DatabaseType, at?: string): void {
  setOperatorAccount(db, null, "gateway-token", at, { kind: "unset" });
}

export interface Recovery {
  accountId: string;
  email: string;
  /** What had to be put right, so that it can be said and recorded. */
  did: string[];
  /** The raw reset token: shown once, and never stored. The page that takes it is `/reset#<token>`. */
  token: string;
  expiresAt: string;
  /** The account was another owner's, so what is personal went to it. */
  tookPlace: boolean;
}

/** The account `recover` would work on, and whether that is a different one from the operator's (so it would take the place). */
export interface RecoveryTarget {
  user: NonNullable<ReturnType<typeof getUserById>>;
  takesPlace: boolean;
  /** The account that is the operator's now, when it still exists. */
  current: { id: string; email: string } | undefined;
  /** Why it has to be said: what the account is now. */
  was: "owner" | "member" | "disabled-owner" | "disabled-member";
}

/** The account the setting names, and whether it was chosen: even one that lapsed or was deleted still names who. */
function chosenAccountId(db: DatabaseType): string | undefined {
  const choice = readOperatorChoice(db);
  return choice.state === "chosen" || choice.state === "lapsed" ? choice.accountId : undefined;
}

/** Throws when there is nothing to recover: no such account, or an operator's account that is gone and no other named. */
export function recoveryTarget(db: DatabaseType, rawEmail: string | undefined): RecoveryTarget {
  const chosenId = chosenAccountId(db);
  const user = rawEmail ? ownerByEmail(db, rawEmail) : chosenId ? getUserById(db, chosenId) : undefined;
  if (!user) {
    throw new OperatorCommandError(chosenId
      ? "The operator's account has been deleted: give the email of another owner account to make it the operator's"
      : "Nobody is the operator's account yet: give the email of the account to recover");
  }
  const current = chosenId ? getUserById(db, chosenId) : undefined;
  const role = user.instanceRole === "owner" ? "owner" : "member";
  const was = user.status === "active" ? role : (`disabled-${role}` as const);
  return { user, takesPlace: user.id !== chosenId, current: current && { id: current.id, email: current.email }, was };
}

export interface RecoverOptions extends SetOptions {
  now?: number;
  /**
   * The person at the terminal has been told this account takes the operator's place, with everything personal to it, and
   * said yes. Without it a recovery of any account but the operator's own is refused, whoever that account is.
   */
  takePlace?: boolean;
}

/**
 * `recover [<email>]`: the chosen account is an active owner again (re-enabled and promoted if it had been disabled or
 * demoted) and gets a reset link, good once and for a day. The choice and its confirmation stay. With the email of another
 * owner account it becomes the operator's instead, which is the way when the chosen account was deleted. Each use is
 * recorded, and shown beside who chose and when.
 */
export function recoverOperatorAccount(db: DatabaseType, rawEmail: string | undefined, options: RecoverOptions): Recovery {
  const now = options.now ?? Date.now();
  const at = options.at ?? new Date(now).toISOString();
  const { user, takesPlace } = recoveryTarget(db, rawEmail);
  if (takesPlace && !options.takePlace) {
    throw new OperatorCommandError(`${user.email} is not the operator's account: recovering it would make it the operator's, with everything personal to the operator. Say so on purpose to go ahead`);
  }
  const did: string[] = [];
  return db.transaction((): Recovery => {
    const patch: { status?: "active"; instanceRole?: "owner" } = {};
    if (user.status !== "active") { patch.status = "active"; did.push("enabled it"); }
    if (user.instanceRole !== "owner") { patch.instanceRole = "owner"; did.push("made it an owner"); }
    if (Object.keys(patch).length > 0) updateUser(db, user.id, patch, now);
    const tookPlace = takesPlace;
    if (tookPlace) {
      setOperatorAccount(db, user.id, "gateway-token", at, { confirm: options.authRequired, kind: "recovered", silent: true });
      did.push(operatorMode(db).closed ? "made it the operator's account" : "chose it as the operator's account");
    }
    // A link made before is not the one now: only this one works.
    revokeOpenResets(db, user.id, now);
    const { token, record } = issueToken(db, { purpose: "reset", email: user.email, userId: user.id, createdBy: "gateway-token", ttlMs: RESET_TTL_MS, now });
    db.prepare("INSERT INTO calendar_operator_events (at, kind, by, account_id, detail) VALUES (?, 'recovered', 'gateway-token', ?, ?)")
      .run(at, user.id, did.length > 0 ? did.join(", ") : "made a sign-in link");
    return { accountId: user.id, email: user.email, did, token, expiresAt: record.expiresAt, tookPlace };
  }).immediate();
}
