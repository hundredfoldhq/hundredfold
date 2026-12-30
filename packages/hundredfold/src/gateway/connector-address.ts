import { personalEmployeeJobRefusal } from "../calendar/privacy/personal-employees.js";
import { leadingAddress } from "../connectors/shared/address.js";
import { isCommand } from "../connectors/slack/threads.js";
import { removeSpentDownloads } from "../sessions/turn/superseded.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { Connector, Employee, IncomingMessage } from "../shared/types.js";
import { scopedDepartmentOf } from "../work-items/department-scope.js";

/** A message that names its employee: the employee and what goes to them, or the name that cannot be reached. */
export type Addressed = { employee: Employee; msg: IncomingMessage } | { unreachable: string };

/** The employee of that name whom a connector may reach. Scoped employees and a person's own agents are not among them. */
function reachable(name: string, roster: ReadonlyMap<string, Employee>): Employee | undefined {
  let employee = roster.get(name);
  if (!employee) {
    const alike = [...roster.values()].filter((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
    if (alike.length === 1) employee = alike[0];
  }
  if (!employee || scopedDepartmentOf(employee.name) || personalEmployeeJobRefusal(initDb(), employee.name)) return undefined;
  return employee;
}

/**
 * Who a message is for, when it says: a typed `@<name>` first, else the employee whose message it replies to. Nothing
 * else about it counts. Undefined is a message that names nobody, which goes where it always did.
 */
export function addressedTo(msg: IncomingMessage, roster: ReadonlyMap<string, Employee>): Addressed | undefined {
  const typed = leadingAddress(msg.addressText);
  const name = typed?.name ?? msg.answersEmployee;
  if (!name) return undefined;
  const employee = reachable(name, roster);
  if (!employee) return { unreachable: name };

  // An album's other parts are told the address but do not carry it in their own text.
  const own = typed && msg.text.startsWith(msg.addressText!) ? typed.length : 0;
  const cut = (text: string): string => (text.slice(own).trim() ? text.slice(own) : text);
  const words = cut(msg.text);
  // A command is matched on the whole text, so nothing is quoted ahead of one.
  const quoted = msg.answeredText && !isCommand(words)
    ? `[In reply to this message from ${msg.answersEmployee}: "${msg.answeredText}"]\n\n`
    : "";
  return {
    employee,
    msg: {
      ...msg,
      // One session per employee and chat, apart from the coordinator's and from every other chat's.
      sessionKey: `${msg.sessionKey}:@${employee.name}`,
      text: quoted + words,
      ...(msg.typedText !== undefined ? { typedText: cut(msg.typedText) } : {}),
    },
  };
}

/** Tell the chat, and give the message to no session. The words are the same whyever the name cannot be reached. */
export async function refuseUnreachable(msg: IncomingMessage, name: string, connector: Connector): Promise<void> {
  removeSpentDownloads(msg.attachments.flatMap((attachment) => attachment.localPath ?? []));
  if (msg.albumFollower) return;
  logger.info(`Refused a ${msg.source} message: no employee of the name it gives can be reached`);
  const target = connector.reconstructTarget(msg.replyContext);
  target.messageTs ??= msg.messageId;
  await connector.replyMessage(target, `No employee called "${name.slice(0, 64)}" can be reached from here. Your message was not delivered.`);
}
