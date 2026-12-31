import { CONNECTOR_REQUESTER } from "../calendar/privacy/requesters.js";
import { chatToken } from "../calendar/privacy/session-chats.js";
import { OPERATOR_BEHIND, type Behind } from "../calendar/privacy/session-people.js";
import type { SessionManager, RouteOptions } from "../sessions/manager.js";
import type { Connector, IncomingMessage, Employee } from "../shared/types.js";
import { addressedTo, refuse, type Addressed } from "./connector-address.js";
import { logger } from "../shared/logger.js";

/**
 * A connector's message goes into a session. Connectors are the operator's, so a session they open acts for the operator,
 * and the operator is behind whatever they write in (call C85). Which chat it came from is behind the session too: only
 * the operator's own one-to-one chat may use private memory or reach the operator's own agents (`chat-access.ts`).
 *
 * `employee` is the one the connector is bound to, if it is, and takes every message. Otherwise a message that names one
 * of `roster` goes to that employee's own session, on a connector set to address employees.
 */
export async function routeConnectorMessage(
  manager: Pick<SessionManager, "route">,
  msg: IncomingMessage,
  connector: Connector,
  employee?: Employee,
  roster: ReadonlyMap<string, Employee> = new Map(),
): Promise<unknown> {
  const behind: Behind = [...OPERATOR_BEHIND, chatToken(msg.connector, msg.directSender)];
  const options: RouteOptions = { requester: CONNECTOR_REQUESTER, behind };
  if (employee) return manager.route(msg, connector, { ...options, employee });
  let addressed: Addressed | undefined;
  try {
    addressed = addressedTo(msg, roster);
  } catch (err) {
    // Said in the chat and not handed to the coordinator: it may well have been for somebody else.
    logger.error(`Could not work out who a ${msg.source} message is for: ${err instanceof Error ? err.message : err}`);
    addressed = { unknown: true };
  }
  if (!addressed) return manager.route(msg, connector, options);
  if (!("msg" in addressed)) return refuse(msg, addressed, connector);
  return manager.route(addressed.msg, connector, { ...options, employee: addressed.employee, addressed: true });
}
