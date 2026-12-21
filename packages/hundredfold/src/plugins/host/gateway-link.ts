import { emitHostNotice, requireHostGateway, setHostGateway, type HostGateway, type HostNoticeLevel } from "../../apps/host/gateway-link.js";
import type { HostVerb } from "../../apps/host/permissions.js";

export type { HostConnectorSendOutcome as PluginConnectorSendOutcome, HostNoticeLevel as PluginNoticeLevel } from "../../apps/host/gateway-link.js";

export type PluginHostGateway = HostGateway;

export function setPluginHostGateway(next: PluginHostGateway | null): void {
  setHostGateway("plugin", next);
}

export function requirePluginHostGateway(verb: HostVerb): PluginHostGateway {
  return requireHostGateway("plugin", verb);
}

export function emitPluginNotice(pluginId: string, message: string, level: HostNoticeLevel): void {
  emitHostNotice({ kind: "plugin", id: pluginId }, message, level);
}
