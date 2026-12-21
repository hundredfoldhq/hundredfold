import { todoVerbs as hostTodoVerbs } from "../../apps/host/todos.js";

export type { HostTodoDraft as PluginTodoDraft } from "../../apps/host/todos.js";

export function todoVerbs(pluginId: string, _author: string) {
  return hostTodoVerbs({ kind: "plugin", id: pluginId });
}
