import { employeeVerbs as hostEmployeeVerbs } from "../../apps/host/employees.js";

export function employeeVerbs(pluginId: string) {
  return hostEmployeeVerbs({ kind: "plugin", id: pluginId });
}
