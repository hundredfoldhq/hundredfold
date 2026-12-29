import type { ApiContext } from "../../gateway/api.js";
import { spawnSession } from "../../gateway/spawn-session.js";
import { redactText } from "../../shared/redact.js";
import type { HostGateway } from "./gateway-link.js";

/** The verbs' gateway as a running server provides it. Where a notice goes is the caller's: each runtime has its own event. */
export function hostGatewayFor(context: ApiContext, emitNotice: HostGateway["emitNotice"]): HostGateway {
  return {
    spawnSession: (input) => spawnSession(context, input),
    emitNotice,
    sendConnectorMessage: async (connector, message) => {
      const target = context.connectors.get(connector);
      if (!target) return { ok: false, error: `no connector "${connector}" is configured` };
      // The same redaction `POST /api/connectors/:name/send` applies, so the
      // in-process path cannot leak what the route would mask.
      try {
        const to = { channel: message.channel, ...(message.thread ? { thread: message.thread } : {}) };
        await target.sendMessage(to, redactText(message.text));
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      return { ok: true };
    },
  };
}
