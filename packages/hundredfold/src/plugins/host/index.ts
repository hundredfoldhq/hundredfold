import { createHost, type Host } from "../../apps/host/index.js";

/** The host verbs live in `apps/host/`; plugins reach them from here until they are removed. */

export type { HostTodoDraft as PluginTodoDraft, HostSpawnRequest as PluginSpawnRequest, HostNoteDraft as PluginNoteDraft, ConnectorMessage as PluginConnectorMessage, CronJobSummary as PluginCronJob } from "../../apps/host/index.js";

export type PluginHost = Host;

export function createPluginHost(pluginId: string): PluginHost {
  return createHost({ kind: "plugin", id: pluginId });
}
