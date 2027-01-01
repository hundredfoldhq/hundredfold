import readline from "node:readline/promises";
import { initDb } from "../shared/db.js";
import { loadConfig } from "../shared/config.js";
import { shouldRequireGatewayAuth } from "../gateway/auth.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { closingList, type ClosingList } from "../calendar/operator-closing.js";
import {
  insideAgentSession, OperatorCommandError, recoverOperatorAccount, recoveryTarget, reportOperatorAccount, setOperatorByToken, unsetOperatorByToken,
  type RecoveryTarget,
} from "../calendar/operator-recovery.js";
import { getUserByEmail, normalizeEmail } from "../accounts/users.js";
import { resolveLocalGatewayConnection } from "../gateway/lifecycle.js";

/**
 * `hundredfold operator-account show | set <email> | unset | recover [<email>]` (spec 013, call C79): decides who the
 * operator's account is, from the gateway's machine, with the app closed or open. It is the way back in, so it never runs
 * inside an agent's session, which holds an id in its environment, and it proves it is on the machine the way the
 * database file does: by being able to open it.
 */

export interface CommandOptions { json?: boolean; yes?: boolean }

function refuseInsideAgent(): void {
  if (insideAgentSession(process.env)) {
    throw new OperatorCommandError("This command decides who the operator is, so it does not run inside an agent's session. Run it in a terminal on the gateway's machine.");
  }
}

const authOn = (): boolean => {
  try {
    return shouldRequireGatewayAuth(loadConfig());
  } catch {
    return false;
  }
};

function describeClosing(list: ClosingList): string[] {
  const lines = ["Confirming this account closes what is personal to the operator to every other owner account:"];
  const kinds = (kind: ClosingList["boards"][number]["kind"]) => list.boards.filter((board) => board.kind === kind).map((board) => board.department);
  lines.push(`  personal boards: ${kinds("personal").join(", ") || "none"}`);
  lines.push(`  private boards: ${list.boards.filter((board) => board.kind === "private").map((board) => `${board.department} (closes to ${board.closesTo === "operator" ? "the operator" : "other owners"})`).join(", ") || "none"}`);
  lines.push(`  other owner accounts: ${list.otherOwners.map((owner) => owner.displayName).join(", ") || "none"}`);
  lines.push(`  browsers with no account (they lose the personal things and keep the company; signing in keeps them): ${list.browsers.map((browser) => `${browser.name} (last used ${browser.lastSeenAt})`).join("; ") || "none"}`);
  lines.push(`  remote connectors with no account (connect again with this account's email to keep them): ${list.connectors.map((connector) => connector.email).join(", ") || "none"}`);
  lines.push(`  messaging connectors (they go on acting for the operator; anyone on one acts as the operator): ${list.messaging.map((connector) => `${connector.id} answers ${connector.answers}`).join("; ") || "none"}`);
  lines.push(`  chats begun from a browser with no account: ${list.chatsActingForNobody} (they act for nobody from now on)`);
  lines.push(`  open reset links of this account that end: ${list.resetLinks}`);
  lines.push("", list.cannotStop);
  return lines;
}

async function confirmed(options: CommandOptions, question: string): Promise<boolean> {
  if (options.yes) return true;
  if (!process.stdin.isTTY) throw new OperatorCommandError("Not a terminal: pass --yes to go ahead after reading the list above");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
}

export function runOperatorAccountShow(options: CommandOptions = {}): void {
  const report = reportOperatorAccount(initDb());
  if (options.json) return console.log(JSON.stringify(report, null, 2));
  const who = report.account ? `${report.account.displayName} <${report.account.email}> (${report.account.role}, ${report.account.status})` : "nobody";
  console.log(`Operator's account: ${who}`);
  console.log(`State: ${report.choice}${report.closed ? ", confirmed: other owner accounts read nothing personal to the operator" : ", not confirmed: every owner account reads everything"}`);
  if (report.chosenBy) console.log(`Chosen by ${report.chosenBy} at ${report.chosenAt}${report.confirmedAt ? `, confirmed ${report.confirmedAt}` : ""}`);
  console.log(`Owner accounts: ${report.owners.map((owner) => `${owner.displayName} <${owner.email}>`).join(", ") || "none"}`);
  for (const event of report.events) console.log(`  ${event.at}  ${event.kind}  by ${event.by}${event.detail ? `  (${event.detail})` : ""}`);
}

export async function runOperatorAccountSet(email: string, options: CommandOptions = {}): Promise<void> {
  refuseInsideAgent();
  const db = initDb();
  const normalized = normalizeEmail(email);
  const user = normalized ? getUserByEmail(db, normalized) : undefined;
  if (!user) throw new OperatorCommandError(`There is no account with the email ${email}`);
  const auth = authOn();
  if (auth) {
    for (const line of describeClosing(closingList(db, user.id, loadConfig(), HUNDREDFOLD_HOME))) console.log(line);
    if (!(await confirmed(options, `Make ${user.email} the operator's account and confirm it?`))) return console.log("Nothing changed.");
  } else {
    console.log("Sign-in is turned off, so everyone who reaches the app is the operator: the account is chosen, and nothing can be confirmed or closed.");
  }
  const made = setOperatorByToken(db, email, { authRequired: auth });
  console.log(made.confirmed ? `${user.email} is the operator's account, and confirmed.` : `${user.email} is chosen as the operator's account. Nothing is closed until it is confirmed.`);
  await tellGateway();
}

export async function runOperatorAccountUnset(options: CommandOptions = {}): Promise<void> {
  refuseInsideAgent();
  console.log("Unsetting shares everything personal to the operator with every owner account again.");
  if (!(await confirmed(options, "Unset the operator's account?"))) return console.log("Nothing changed.");
  unsetOperatorByToken(initDb());
  console.log("Nobody is the operator's account: every owner account reads everything, as before it was confirmed.");
  await tellGateway();
}

/** The address the one-time link opens at: the gateway's own, when it is running, else for the person to fill in. */
function linkBase(): string {
  try {
    const connection = resolveLocalGatewayConnection(HUNDREDFOLD_HOME);
    return connection ? `http://127.0.0.1:${connection.port}` : "<the address you open the app at>";
  } catch {
    return "<the address you open the app at>";
  }
}

const WAS_WORDS: Record<RecoveryTarget["was"], string> = {
  owner: "an owner account", member: "a board member's account, not an owner's: recovering it makes it an owner",
  "disabled-owner": "a disabled owner account: recovering it switches it on", "disabled-member": "a disabled board member's account: recovering it switches it on and makes it an owner",
};

/** Says who would be the operator, and what that opens, when it is not the operator's own account; asks once. False when the person said no. */
async function warnTakingPlace(target: RecoveryTarget, options: CommandOptions): Promise<boolean> {
  if (!target.takesPlace) return true;
  const now = target.current ? `${target.current.email} is the operator's account now` : "Nobody has an account that is the operator's now";
  console.log(`${now}. ${target.user.email} is ${WAS_WORDS[target.was]}. Recovering it makes it the operator's: everything personal to the operator goes to it, and the other accounts lose it.`);
  return confirmed(options, `Make ${target.user.email} the operator's account?`);
}

export async function runOperatorAccountRecover(email: string | undefined, options: CommandOptions = {}): Promise<void> {
  refuseInsideAgent();
  const db = initDb();
  const target = recoveryTarget(db, email);
  if (!(await warnTakingPlace(target, options))) return console.log("Nothing changed.");
  const recovery = recoverOperatorAccount(db, email, { authRequired: authOn(), takePlace: target.takesPlace });
  console.log(`Recovered ${recovery.email}${recovery.did.length > 0 ? `: ${recovery.did.join(", ")}` : ""}.`);
  console.log("Open this link to set a new password; it works once and for a day:");
  console.log(`  ${linkBase()}/reset#${recovery.token}`);
  await tellGateway();
}

/** The gateway, if it is running, learns of the change by the database itself: sockets and chats re-ask who may read. */
async function tellGateway(): Promise<void> {
  console.log("A running gateway reads the change at once for who may see what; an app that is already open shows it once reloaded, and the calendars follow at the next sweep or restart.");
}
