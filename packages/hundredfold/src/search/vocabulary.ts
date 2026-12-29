import { orgRegistry } from "../gateway/org-registry.js";
import { memberEmployeeIsHidden } from "../shared/personal-persona.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { listLabels } from "../work-items/labels.js";
import { WORK_ITEM_STATUS_VALUES } from "../work-items/store.js";
import type { SearchVocabulary } from "./query-grammar.js";

/**
 * The live vocabulary inference is allowed to draw on: real statuses, real
 * people, real departments, real labels. This is the impure half of the
 * grammar, kept apart from it so every parsing rule stays unit-testable — and
 * it is why a plain word can only ever become a facet that actually exists.
 */
export function buildSearchVocabulary(config?: HundredfoldConfig): SearchVocabulary {
  // A board member's own employees are not words the search knows: the member chose their names (call C94).
  const employees = [...orgRegistry(config).values()].filter((employee) => !memberEmployeeIsHidden(employee.name));
  return {
    statuses: WORK_ITEM_STATUS_VALUES,
    assignees: employees.map((employee) => employee.name),
    departments: [...new Set(employees.map((employee) => employee.department))],
    labels: listLabels().map((label) => label.name),
  };
}
