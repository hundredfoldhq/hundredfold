import { HostVerbError } from "./errors.js";
import { requireHostGateway } from "./gateway-link.js";
import type { HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";

export interface ConnectorMessage {
  /** The channel as that connector spells it — a Slack channel id, a chat id. */
  channel: string;
  text: string;
  /** Reply into a thread rather than to the channel, where the connector has
   *  threads at all. */
  thread?: string;
}

export interface HostConnectors {
  /** Send through a configured connector, named as `config.yaml` names it. */
  send(connector: string, message: ConnectorMessage): Promise<void>;
}

export function connectorVerbs(owner: HostOwner): HostConnectors {
  return {
    async send(connector, message) {
      assertVerbAllowed(owner.id, "connectors.send", owner.kind);
      const outcome = await requireHostGateway(owner.kind, "connectors.send").sendConnectorMessage(
        connector,
        message,
      );
      if (!outcome.ok) {
        throw new HostVerbError(
          "connectors.send",
          "refused",
          `host.connectors.send refused: ${outcome.error}`,
          owner.kind,
        );
      }
    },
  };
}
