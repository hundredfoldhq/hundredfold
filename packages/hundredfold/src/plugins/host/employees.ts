import { orgRegistry } from "../../gateway/org-registry.js";
import { personaIsHidden } from "../../shared/personal-persona.js";
import type { Employee } from "../../shared/types.js";
import { assertVerbAllowed } from "./permissions.js";

export interface PluginHostEmployees {
  list(): Employee[];
}

export function employeeVerbs(pluginId: string): PluginHostEmployees {
  return {
    list() {
      assertVerbAllowed(pluginId, "employees.list");
      // A plugin is no person: it reads a person's own employee without its persona.
      return [...orgRegistry().values()].map((employee) => (personaIsHidden(employee.name) ? { ...employee, persona: "" } : employee));
    },
  };
}
