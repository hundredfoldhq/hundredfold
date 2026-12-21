import { orgRegistry } from "../../gateway/org-registry.js";
import { memberEmployeeIsHidden, personaIsHidden } from "../../shared/personal-persona.js";
import type { Employee } from "../../shared/types.js";
import type { HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";

export interface HostEmployees {
  list(): Employee[];
}

export function employeeVerbs(owner: HostOwner): HostEmployees {
  return {
    list() {
      assertVerbAllowed(owner.id, "employees.list", owner.kind);
      // Neither a plugin nor an app is a person: it reads a person's own employee without its persona, and a board member's own employees not at all (call C94).
      return [...orgRegistry().values()].filter((employee) => !memberEmployeeIsHidden(employee.name)).map((employee) => (personaIsHidden(employee.name) ? { ...employee, persona: "" } : employee));
    },
  };
}
