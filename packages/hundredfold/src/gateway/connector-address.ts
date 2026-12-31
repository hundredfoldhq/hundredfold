import { personalEmployeeJobRefusal } from "../calendar/privacy/personal-employees.js";
import { addressedSessionKey, leadingAddress } from "../connectors/shared/address.js";
import { isCommand } from "../connectors/slack/threads.js";
import { operatorReachesOwnAgent } from "../sessions/scoped-connector.js";
import { removeSpentDownloads } from "../sessions/turn/superseded.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { Connector, Employee, IncomingMessage } from "../shared/types.js";
import { scopedDepartmentOf } from "../work-items/department-scope.js";

/**
 * A message that is for an employee: the employee and what goes to them, or why it goes to nobody: the name cannot be
 * reached (`typed` by the sender, or that of whoever they replied to), or who it is for could not be found out.
 */
export type Addressed = { employee: Employee; msg: IncomingMessage } | { unreachable: string; typed: boolean } | { unknown: true };

type Refusal = Exclude<Addressed, { msg: IncomingMessage }>;

/**
 * The employee of that name whom this message may reach. Scoped employees are not among them, and a person's own agents
 * only for the operator naming their own from their one-to-one chat.
 */
function reachable(msg: IncomingMessage, name: string, roster: ReadonlyMap<string, Employee>): Employee | undefined {
  let employee = roster.get(name);
  if (!employee) {
    const alike = [...roster.values()].filter((candidate) => String(candidate.name).toLowerCase() === name.toLowerCase());
    if (alike.length === 1) employee = alike[0];
  }
  if (!employee || scopedDepartmentOf(employee.name)) return undefined;
  if (personalEmployeeJobRefusal(initDb(), employee.name) && !operatorReachesOwnAgent(msg, String(employee.name))) return undefined;
  // An employee file may name a number, which a session and a sent message would record as another name.
  return { ...employee, name: String(employee.name) };
}

/**
 * Who a message is for, when it says: a typed `@<name>` first, else the employee whose message it replies to. Nothing
 * else about it counts. Undefined is a message that names nobody, which goes where it always did.
 */
export function addressedTo(msg: IncomingMessage, roster: ReadonlyMap<string, Employee>): Addressed | undefined {
  const typed = leadingAddress(msg.addressText);
  if (!typed && msg.lookupFailed) return { unknown: true };
  const name = typed?.name ?? msg.answersEmployee;
  if (!name) return undefined;
  const employee = reachable(msg, name, roster);
  if (!employee) return { unreachable: name, typed: !!typed };
  // An album's other parts are told the address but do not carry it in their own text.
  const own = typed && msg.text.startsWith(msg.addressText!) ? typed.length : 0;
  return { employee, msg: forEmployee(msg, employee, own) };
}

/** What goes to the employee: the message without the `own` characters of its address, in their session for the chat. */
function forEmployee(msg: IncomingMessage, employee: Employee, own: number): IncomingMessage {
  const cut = (text: string): string => (text.slice(own).trim() ? text.slice(own) : text);
  const words = cut(msg.text);
  // A command is matched on the whole text, so nothing is quoted ahead of one. Nor is anything
  // that may be private when it is not known to whom.
  const quote = msg.answeredText && msg.answeredBoards && !isCommand(words)
    ? { text: `[In reply to this message from ${msg.answersEmployee}: "${msg.answeredText}"]\n\n`, boards: msg.answeredBoards }
    : undefined;
  return {
    ...msg,
    // One session per employee and chat, apart from the coordinator's and from every other chat's.
    sessionKey: addressedSessionKey(msg.sessionKey, employee.name),
    text: words,
    quote,
    ...(msg.typedText !== undefined ? { typedText: cut(msg.typedText) } : {}),
  };
}

/** Albums a refusal has been said of, so its other parts add nothing. */
const refusedAlbums = new Map<string, number>();

function saidOfAlbum(msg: IncomingMessage): boolean {
  if (!msg.album) return false;
  const key = `${msg.connector}:${msg.album}`;
  for (const [other, at] of refusedAlbums) if (Date.now() - at > 5 * 60_000) refusedAlbums.delete(other);
  if (refusedAlbums.has(key)) return true;
  refusedAlbums.set(key, Date.now());
  return false;
}

/**
 * Tell the chat, and give the message to no session. A typed name is answered in the same words whyever it cannot be
 * reached, and a reply without the name, which its sender never typed and may be a person's own agent's.
 */
export async function refuse(msg: IncomingMessage, why: Refusal, connector: Connector): Promise<void> {
  try {
    await tell(msg, why, connector);
  } finally {
    try {
      removeSpentDownloads(msg.attachments.flatMap((attachment) => attachment.localPath ?? []));
    } catch (err) {
      // What still needs them could not be read, so they are left where they are.
      logger.warn(`Kept the files of a refused message: ${err instanceof Error ? err.message : err}`);
    }
  }
}

async function tell(msg: IncomingMessage, why: Refusal, connector: Connector): Promise<void> {
  if (saidOfAlbum(msg)) return;
  logger.info(`Refused a ${msg.source} message: ${"unknown" in why ? "who it is for could not be looked up" : "the employee it is for cannot be reached"}`);
  const target = connector.reconstructTarget(msg.replyContext);
  target.messageTs ??= msg.messageId;
  await connector.replyMessage(target, refusal(why));
}

function refusal(why: Refusal): string {
  if ("unknown" in why) return "Who this message is for could not be worked out, so it was not delivered. Please send it again.";
  const who = why.typed ? `No agent called "${why.unreachable.slice(0, 64)}" can` : "The agent you replied to can't";
  return `${who} be reached from here. Your message was not delivered.`;
}
