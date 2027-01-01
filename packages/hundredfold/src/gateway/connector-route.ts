import { CONNECTOR_REQUESTER } from "../calendar/privacy/requesters.js";
import { asNoteBehind, OPERATOR_BEHIND } from "../calendar/privacy/session-people.js";
import type { SessionManager, RouteOptions } from "../sessions/manager.js";
import type { Connector, IncomingMessage, Employee } from "../shared/types.js";

/**
 * A connector's message goes into a session. Connectors are the operator's, so a session they open acts for the operator,
 * and the operator is behind whatever they write in (call C85).
 */
export function routeConnectorMessage(
  manager: Pick<SessionManager, "route">,
  msg: IncomingMessage,
  connector: Connector,
  employee?: Employee,
): Promise<unknown> {
  const options: RouteOptions = { requester: CONNECTOR_REQUESTER, behind: OPERATOR_BEHIND, noteBehind: asNoteBehind(OPERATOR_BEHIND) };
  if (employee) options.employee = employee;
  return manager.route(msg, connector, options);
}
